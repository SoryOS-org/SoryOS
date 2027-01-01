// App launcher ("Apps"): all apps in full screen, with keyboard search.
// An app is pinned to the Dock by dragging it onto the Dock (the launcher steps aside as soon as the
// drag starts, and the app lands where it is dropped) or with a right click → Keep in Dock. It works
// the same for LordOS apps, .lpk packages and Linux apps (sdk/dock.js).
import { View, Text, TextInput, ScrollView, screen, t as tr, appName, refreshApps, APP_CATEGORIES, appCategory, dock, dockIdOf, useStore, settings,
  beginDockDrag, dockDragJustEnded, launcherSections } from '@lordos/sdk';
import { useEffect, useRef, useState } from 'react';
import { Menu } from './Menu.jsx';

const COLS = 6, CELL = 130, ICON = 72;
// Keep large app catalogs from building every icon in one shell render; an interrupted React commit makes the desktop flash black.
const ROW_HEIGHT = 100, ROW_GAP = 26, LIVE_APPS = 42, SIGHT_STEP = 260;
const chunk = (l) => { const out = []; for (let i = 0; i < l.length; i += COLS) out.push(l.slice(i, i + COLS)); return out; };

// area: the display it covers (the main one; global coordinates)
export function Launchpad({ t, apps, onOpen, onClose, area = { x: 0, y: 0, w: screen.width, h: screen.height } }) {
  useEffect(refreshApps, []);
  const A = useRef(area);
  A.current = area;
  const [query, setQuery] = useState('');
  const [cat, setCat] = useState(null);                      // null: all
  const q = query.trim().toLowerCase();
  const match = (a) => [appName(a), a.name, a.id, a.genericName, a.keywords, a.comment].some((v) => v && String(v).toLowerCase().includes(q));
  const present = APP_CATEGORIES.filter((c) => apps.some((a) => appCategory(a) === c));
  const list = apps.filter((a) => (!q || match(a)) && (q || !cat || appCategory(a) === cat));
  // all of them, no search and no chip: the person's apps, then the Android apps under their own heading (LordOS-bridge
  // docs/ANDROID.md §3.1, mockup 3; the SDK already lists them last)
  const parts = !q && !cat ? launcherSections(list) : null;
  const rows = chunk(parts ? parts.apps : list);
  const droidRows = parts ? chunk(parts.android) : [];
  const windowed = list.length > LIVE_APPS;
  const [sight, setSight] = useState({ y: 0, h: Math.max(1, area.h) });
  const onScroll = (y, h) => {
    const top = Math.floor(y / SIGHT_STEP) * SIGHT_STEP;
    setSight((old) => old.y === top && old.h === h ? old : { y: top, h: h || old.h });
  };
  const inSight = (top) => top + ROW_HEIGHT >= sight.y - sight.h * 0.25 && top <= sight.y + sight.h * 1.25;
  const gridRows = [
    ...rows.map((row, r) => ({ key: `a${r}`, row, top: r * (ROW_HEIGHT + ROW_GAP) })),
    ...(droidRows.length ? [{ key: 'android', header: true, top: rows.length * (ROW_HEIGHT + ROW_GAP) }] : []),
    ...droidRows.map((row, r) => ({ key: `d${r}`, row, top: (rows.length + 1 + r) * (ROW_HEIGHT + ROW_GAP) })),
  ];
  const open = (id) => { onClose(); onOpen(id); };
  useStore(settings, (s) => s.dockPinned);                   // «Keep in Dock» changes immediately
  const [ctx, setCtx] = useState(null);                       // { app, x, y }

  return (
    <View onClick={onClose} style={{
      position: 'absolute', left: area.x, top: area.y, width: area.w, height: area.h, alignItems: 'center',
      backgroundColor: t.effects ? 'rgba(10,10,16,0.35)' : 'rgba(18,18,24,0.94)', backdropFilter: `blur(${t.effects ? 32 : 0}px)`,
    }}>
      <View onClick={(e) => e.stopPropagation()} style={{ marginTop: 48, width: 260 }}>
        <TextInput value={query} onChange={setQuery} placeholder={tr('shell.launchpad.search')} autoFocus
          onSubmit={() => list[0] && open(list[0].id)} onCancel={onClose}
          style={{ backgroundColor: 'rgba(255,255,255,0.14)', border: '1px solid rgba(255,255,255,0.22)' }} />
      </View>
      {!q && (
        <View onClick={(e) => e.stopPropagation()} style={{ marginTop: 22, flexDirection: 'row', gap: 6 }}>
          {[null, ...present].map((c) => (
            <View key={c || 'all'} onClick={() => setCat(c)} style={{ paddingHorizontal: 12, paddingVertical: 5, borderRadius: 14,
              backgroundColor: c === cat ? 'rgba(255,255,255,0.32)' : 'rgba(255,255,255,0.1)' }}>
              <Text style={{ fontSize: 12, fontWeight: 600, color: '#fff' }}>{c ? tr(`shell.category.${c}`) : tr('shell.category.all')}</Text>
            </View>
          ))}
        </View>
      )}
      <ScrollView onClick={(e) => e.stopPropagation()} onScroll={windowed ? onScroll : undefined}
        style={{ marginTop: q ? 40 : 14, height: Math.max(1, area.h - 190), width: Math.max(1, Math.min(COLS * CELL, area.w - 20)) }}>
      <View style={{ gap: 26, paddingVertical: 16 }}>
        {gridRows.map(({ key, row, top, header }) => (header
          ? <Text key={key} style={{ fontSize: 15, fontWeight: 700, color: 'rgba(255,255,255,0.75)', textAlign: 'start', paddingHorizontal: 12, marginBottom: -12 }}>{tr('shell.category.Android')}</Text>
          : !windowed || inSight(top) ? (
          <View key={key} style={{ height: ROW_HEIGHT, flexDirection: 'row' }}>
            {row.map((a) => (
              <View key={a.id} onClick={(e) => { e.stopPropagation(); if (!dockDragJustEnded()) open(a.id); }}
                onMouseDown={(e) => { if (!e.button && dockIdOf(a)) beginDockDrag({ id: dockIdOf(a), Icon: a.Icon, x: e.x, y: e.y, source: 'launcher', onStart: onClose }); }}
                onContextMenu={(e) => { e.stopPropagation(); setCtx({ app: a, x: e.x, y: e.y }); }}
                style={{ width: CELL, height: ROW_HEIGHT, alignItems: 'center', justifyContent: 'flex-start', gap: 10 }}>
                {a.Icon ? <a.Icon size={ICON} /> : null}
                {/* a name wider than its cell ends with "…" instead of being cut mid-letter ("Información del sist") */}
                <Text style={{ fontSize: 13, fontWeight: 500, color: '#fff', whiteSpace: 'nowrap', maxWidth: CELL - 10, overflow: 'hidden', textOverflow: 'ellipsis' }}>{appName(a)}</Text>
              </View>
            ))}
          </View>
          ) : <View key={key} style={{ height: ROW_HEIGHT }} />))}
        {list.length === 0 && <Text style={{ fontSize: 14, color: 'rgba(255,255,255,0.7)', textAlign: 'center' }}>{tr('shell.launchpad.empty')}</Text>}
      </View>
      </ScrollView>
      {ctx && (
        <Menu x={ctx.x} y={ctx.y} onClose={() => setCtx(null)} items={[
          { label: tr('shell.dock.open'), onClick: () => open(ctx.app.id) },
          ...(dockIdOf(ctx.app) ? [{ label: tr('shell.dock.keep'), checked: dock.isPinned(ctx.app), disabled: dock.isPinned(ctx.app) && !dock.canRemove(ctx.app),
            onClick: () => (dock.isPinned(ctx.app) ? dock.unpin(ctx.app) : dock.pin(ctx.app)) }] : []),
        ]} />
      )}
    </View>
  );
}
