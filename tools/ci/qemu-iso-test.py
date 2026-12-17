#!/usr/bin/env python3
"""Boot a LordOS live ISO under QEMU/OVMF and require the desktop's first frame."""
import argparse
import base64
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import time


def connect(path, deadline):
    while time.monotonic() < deadline:
        try:
            s = socket.socket(socket.AF_UNIX)
            s.settimeout(5)
            s.connect(str(path))
            return s
        except (FileNotFoundError, ConnectionRefusedError):
            time.sleep(0.25)
    raise TimeoutError(f"QEMU socket did not become ready: {path}")


class JsonSocket:
    def __init__(self, sock):
        self.sock = sock
        self.file = sock.makefile("rwb")

    def read(self):
        while True:
            msg = json.loads(self.file.readline())
            if "event" not in msg and "QMP" not in msg:
                return msg

    def command(self, execute, arguments=None):
        request = {"execute": execute}
        if arguments is not None:
            request["arguments"] = arguments
        self.file.write((json.dumps(request) + "\r\n").encode())
        self.file.flush()
        result = self.read()
        if "error" in result:
            raise RuntimeError(f"QMP {execute}: {result['error']}")
        return result.get("return")


class Qga(JsonSocket):
    def command(self, execute, arguments=None):
        request = {"execute": execute}
        if arguments is not None:
            request["arguments"] = arguments
        self.file.write((json.dumps(request) + "\r\n").encode())
        self.file.flush()
        while True:
            result = json.loads(self.file.readline())
            if "error" in result:
                raise RuntimeError(f"QGA {execute}: {result['error']}")
            if "return" in result:
                return result["return"]

    def guest_output(self, shell_command, deadline):
        result = self.command("guest-exec", {
            "path": "/bin/sh", "arg": ["-c", shell_command], "capture-output": True
        })
        while time.monotonic() < deadline:
            status = self.command("guest-exec-status", {"pid": result["pid"]})
            if status.get("exited"):
                out = base64.b64decode(status.get("out-data", "")).decode(errors="replace")
                err = base64.b64decode(status.get("err-data", "")).decode(errors="replace")
                return status.get("exitcode", 1), out, err
            time.sleep(2)
        raise TimeoutError("guest command did not finish")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("iso", type=Path)
    ap.add_argument("--output", type=Path, default=Path("qemu-artifacts"))
    ap.add_argument("--timeout", type=int, default=600, help="maximum guest boot wait in seconds")
    args = ap.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    iso = args.iso.resolve()
    if not iso.is_file() or iso.stat().st_size == 0:
        ap.error(f"missing or empty ISO: {iso}")

    code_candidates = [Path("/usr/share/OVMF/OVMF_CODE_4M.fd"), Path("/usr/share/OVMF/OVMF_CODE.fd")]
    vars_candidates = [Path("/usr/share/OVMF/OVMF_VARS_4M.fd"), Path("/usr/share/OVMF/OVMF_VARS.fd")]
    code = next((p for p in code_candidates if p.exists()), None)
    variables = next((p for p in vars_candidates if p.exists()), None)
    if not code or not variables:
        raise RuntimeError("OVMF firmware files were not installed")
    vars_copy = args.output / "OVMF_VARS.fd"
    shutil.copyfile(variables, vars_copy)
    qmp_path = args.output / "qmp.sock"
    qga_path = args.output / "qga.sock"
    serial_path = args.output / "serial.log"
    stderr_path = args.output / "qemu.stderr.log"
    screenshot = args.output / "desktop.png"
    for path in (qmp_path, qga_path, serial_path, stderr_path, screenshot):
        path.unlink(missing_ok=True)

    command = [
        "qemu-system-x86_64", "-machine", "q35,accel=tcg", "-cpu", "max", "-smp", "4", "-m", "4096",
        "-drive", f"if=pflash,format=raw,readonly=on,file={code}",
        "-drive", f"if=pflash,format=raw,file={vars_copy}",
        "-cdrom", str(iso), "-boot", "order=d,strict=on", "-vga", "virtio",
        "-display", "none", "-serial", f"file:{serial_path}", "-no-reboot",
        "-qmp", f"unix:{qmp_path},server=on,wait=off",
        "-chardev", f"socket,id=qga,path={qga_path},server=on,wait=off",
        "-device", "virtio-serial-pci",
        "-device", "virtserialport,chardev=qga,name=org.qemu.guest_agent.0",
    ]
    with stderr_path.open("wb") as stderr:
        proc = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=stderr)
        qmp = qga = None
        try:
            deadline = time.monotonic() + args.timeout
            qmp = JsonSocket(connect(qmp_path, deadline))
            qmp.read()  # QMP greeting
            qmp.command("qmp_capabilities")
            qga = Qga(connect(qga_path, deadline))
            while time.monotonic() < deadline:
                if proc.poll() is not None:
                    raise RuntimeError(f"QEMU exited early with status {proc.returncode}")
                try:
                    qga.command("guest-ping")
                    code, out, err = qga.guest_output(
                        "systemctl is-active --quiet lordos.service && "
                        "journalctl -b -u lordos --no-pager -o cat | grep -F 'first frame on the monitor'",
                        min(deadline, time.monotonic() + 45),
                    )
                    if code == 0 and "first frame on the monitor" in out:
                        (args.output / "desktop-first-frame.txt").write_text(out)
                        qmp.command("screendump", {"filename": str(screenshot), "format": "png"})
                        qmp.command("system_powerdown")
                        print(out.strip())
                        return 0
                    if err:
                        (args.output / "guest-check.stderr.log").write_text(err)
                except (OSError, RuntimeError, json.JSONDecodeError):
                    pass
                time.sleep(5)
            raise TimeoutError(f"LordOS desktop did not report its first frame within {args.timeout}s")
        finally:
            if qga:
                try:
                    code, out, err = qga.guest_output(
                        "journalctl -b --no-pager -o short-monotonic; echo '\n--- failed units ---'; systemctl --failed --no-pager",
                        time.monotonic() + 20,
                    )
                    (args.output / "guest-journal.log").write_text(out + err)
                except Exception as e:
                    (args.output / "guest-journal.log").write_text(f"could not collect guest journal: {e}\n")
            if qmp:
                try:
                    qmp.command("quit")
                except Exception:
                    pass
            try:
                proc.wait(timeout=15)
            except subprocess.TimeoutExpired:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()
            for item in (qmp, qga):
                if item:
                    try:
                        item.sock.close()
                    except OSError:
                        pass


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        print(f"QEMU ISO test failed: {exc}", file=sys.stderr)
        sys.exit(1)
