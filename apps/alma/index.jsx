import {
  View, Text, useTheme, useStore, useAppWindow, useLocale, t, TextArea, Button, ScrollView, Dropdown,
  handsStatus, refreshHands, almaHands, almaHandsModel, startAlmaOrder, answerAlmaCard, stopAlma, newAlmaConversation, ALMA_TOOLS, ALMA_ORDER_MAX, wm,
  sentinelaEngine, refreshSentinelaEngine, setSentinelaPrefs, dictation, dictationAvailable, startDictation, stopDictation, cancelDictation, speak, Markdown,
  codeStatus,
} from '@lordos/sdk';
import { useEffect, useRef, useState } from 'react';

const endKey = (end) => ({
  stopped: 'hands.alma.end.stopped',
  'step-limit': 'hands.alma.end.limit',
  refused: 'hands.alma.end.refused',
  wandering: 'hands.alma.end.wandering',
  repeating: 'hands.alma.end.repeating',
  off: 'hands.alma.end.off',
  'alma-off': 'hands.alma.end.almaOff',
  'no-model': 'hands.settings.almaNeedsModel',
  'no-engine': 'hands.alma.end.engine',
  busy: 'hands.alma.end.busy',
  'model-error': 'hands.alma.end.error',
  'model-failed': 'hands.alma.end.error',
}[end?.end] || 'hands.alma.end.answer');

function answerText(end, lines) {
  if (!end) return '';
  if (end.end === 'done') {
    if (end.say === 'did') {
      const list = lines.filter((line) => line.state === 'ok' && ALMA_TOOLS[line.tool]?.risk === 'write')
        .map((line) => t(`hands.alma.card.${line.tool}`)).filter(Boolean).join('; ');
      return t('hands.alma.end.did', { list });
    }
    if (end.say === 'only-opened') return t('hands.alma.end.onlyOpened', { app: end.opened || '' });
    if (end.say === 'none') return t('hands.alma.end.none');
    return end.answer || t('hands.alma.state.ok');
  }
  if (end.end === 'asked') return end.answer || t('hands.alma.end.error');
  return end.answer || t(endKey(end), { max: end.steps || 12 });
}

export function Icon({ size: s }) {
  const dev = codeStatus().state === 'development';
  return (
    <View accessibilityLabel={dev ? t('about.codeDevelopment') : undefined}
      style={{ width: s, height: s, borderRadius: s * 0.23, background: 'linear-gradient(145deg, #d6a8ff, #7c3aed 58%, #37205b)',
        alignItems: 'center', justifyContent: 'center', boxShadow: `0 ${s * 0.05}px ${s * 0.13}px rgba(68,32,112,0.38)` }}>
      <View style={{ width: s * 0.64, height: s * 0.64, borderRadius: s * 0.24, backgroundColor: 'rgba(255,255,255,0.16)', border: `${Math.max(1, s * 0.035)}px solid rgba(255,255,255,0.8)`, alignItems: 'center', justifyContent: 'center' }}>
        <Text style={{ fontSize: s * 0.43, fontWeight: 700, color: '#fff' }}>A</Text>
      </View>
      {dev ? <View style={{ position: 'absolute', right: -s * 0.08, top: -s * 0.05, paddingHorizontal: Math.max(2, s * 0.06),
        paddingVertical: Math.max(1, s * 0.025), borderRadius: Math.max(2, s * 0.08), backgroundColor: '#ff9f0a',
        border: `${Math.max(1, s * 0.025)}px solid #fff` }}>
        <Text style={{ fontSize: Math.max(6, s * 0.18), lineHeight: Math.max(8, s * 0.22), fontWeight: 800, color: '#241600' }}>DEV</Text>
      </View> : null}
    </View>
  );
}

function Step({ line }) {
  const area = ALMA_TOOLS[line.tool]?.risk === 'write' ? 'card' : 'read';
  const label = t(`hands.alma.${area}.${line.tool}`);
  const state = line.state === 'ok' ? t('hands.alma.state.ok')
    : line.state === 'declined' ? t('hands.alma.state.declined')
      : line.state === 'refused' ? t('hands.alma.state.refused', { why: line.kind || 'refused' })
        : t('hands.alma.state.running');
  return <Text style={{ fontSize: 12, color: line.state === 'refused' ? '#ff9f0a' : undefined }}>{`${line.n}. ${label} · ${state}`}</Text>;
}

function ThinkingCard({ theme, current, open, onToggle }) {
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    if (theme.reduceMotion) return undefined;
    const timer = setInterval(() => setFrame((n) => (n + 1) % 4), 320);
    return () => clearInterval(timer);
  }, [theme.reduceMotion]);
  return (
    <View style={{ width: '100%', padding: 12, borderRadius: 14, border: `1px solid ${theme.separator}`, backgroundColor: theme.mode === 'dark' ? theme.sidebarBg : theme.control, gap: 9 }} accessibilityRole="status">
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9 }}>
        {current.thinking ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
          {[0, 1, 2].map((i) => <Text key={i} style={{ color: theme.accent, fontSize: 15, opacity: theme.reduceMotion ? 0.85 : (frame === i + 1 ? 1 : 0.35) }}>●</Text>)}
        </View> : <Text style={{ color: theme.accent, fontSize: 14 }}>✓</Text>}
        <Text style={{ flex: 1, color: theme.text, fontSize: 13, fontWeight: 600 }}>{current.thinking ? t('hands.alma.thinking') : t('hands.alma.steps', { n: current.lines.length, max: current.max })}</Text>
        <Button small plain label={open ? 'Masquer' : 'Afficher'} onClick={onToggle} />
      </View>
      {open ? <View style={{ paddingLeft: 5, gap: 7 }}>
        {current.thinking ? <Text style={{ fontSize: 12, color: theme.textDim }}>Alma consulte le modèle sélectionné.</Text> : null}
        {current.lines.length ? current.lines.map((line) => <Step key={line.n} line={line} />)
          : current.thinking ? null : <Text style={{ fontSize: 12, color: theme.textDim }}>Aucun outil n’a été nécessaire pour cette réponse.</Text>}
      </View> : null}
    </View>
  );
}

function Approval({ card }) {
  const theme = useTheme();
  const control = [card.role, card.name ? `“${card.name}”` : ''].filter(Boolean).join(' ');
  const body = card.tool === 'open_app' ? t('hands.alma.card.app', { app: card.app || '—' })
    : card.tool === 'type' ? t('hands.alma.card.keys', { window: card.title || card.app || card.win || '—' })
      : t('hands.alma.card.window', { window: card.title || card.app || card.win || '—' });
  return (
    <View style={{ alignSelf: 'center', width: '100%', maxWidth: 680, padding: 15, borderRadius: 14,
      border: `1px solid ${theme.accent}`, backgroundColor: theme.mode === 'dark' ? theme.sidebarBg : theme.windowBg, gap: 9 }}>
      <Text style={{ fontSize: 14, fontWeight: 700, color: theme.accent }}>{t('hands.alma.card.title')}</Text>
      <Text style={{ fontWeight: 600 }}>{t(`hands.alma.card.${card.tool}`)}</Text>
      <Text style={{ lineHeight: 1.4 }}>{body}</Text>
      {control && card.tool !== 'open_app' && card.tool !== 'type' ? <Text>{t('hands.alma.card.control', { control })}</Text> : null}
      {card.text ? <Text style={{ fontFamily: 'monospace', direction: 'ltr' }}>{card.text}</Text> : null}
      {card.danger ? <Text style={{ color: '#ff9f0a' }}>{t('hands.alma.card.danger')}</Text> : null}
      {card.why ? <Text style={{ fontSize: 12, color: theme.textDim }}>{`${t('hands.alma.card.reason')} ${card.why}`}</Text> : null}
      <Text style={{ fontSize: 11, color: theme.textDim }}>{t('hands.alma.card.real')}</Text>
      <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
        <Button label={t('hands.alma.card.skip')} onClick={() => answerAlmaCard(false)} />
        <Button label={t('hands.alma.card.approve')} primary final onClick={() => answerAlmaCard(true)} />
      </View>
    </View>
  );
}

function ConversationMessage({ message, theme }) {
  const mine = message.role === 'user';
  return (
    <View style={{ width: '100%', flexDirection: 'row', justifyContent: mine ? 'flex-end' : 'flex-start', gap: 12, alignItems: 'flex-start' }}>
      {!mine ? <Icon size={28} /> : null}
      <View style={{ maxWidth: mine ? '82%' : undefined, minWidth: 0, flex: mine ? undefined : 1, padding: mine ? 12 : 0,
        borderRadius: 15, backgroundColor: mine ? (theme.mode === 'dark' ? theme.control : '#e9eaf0') : 'transparent' }}>
        {mine
          ? <Text style={{ color: theme.text, lineHeight: 1.55, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{message.text}</Text>
          : <Markdown source={message.text} size={14} color={theme.text} style={{ lineHeight: 1.55, overflowWrap: 'anywhere' }} />}
      </View>
    </View>
  );
}

export default function Alma() {
  const theme = useTheme();
  useAppWindow();
  const { lang } = useLocale();
  const hands = useStore(handsStatus);
  const current = useStore(almaHands);
  const engine = useStore(sentinelaEngine);
  const dict = useStore(dictation);
  const [text, setText] = useState('');
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [voiceError, setVoiceError] = useState('');
  const [traceOpen, setTraceOpen] = useState(true);
  const [messages, setMessages] = useState([]);
  const voiceText = useRef('');
  const voiceReply = useRef(false);
  const addedEnd = useRef(null);
  const chatScroll = useRef(null);

  useEffect(() => { refreshHands(); refreshSentinelaEngine(); }, []);
  useEffect(() => {
    if (!current.end || addedEnd.current === current.end || current.running) return;
    addedEnd.current = current.end;
    const answer = answerText(current.end, current.lines);
    if (answer) setMessages((items) => [...items, { role: 'alma', text: answer }]);
    if (answer && voiceReply.current) { voiceReply.current = false; speak(answer, undefined, 'Alma'); }
  }, [current.end, current.running, current.max, lang]);
  useEffect(() => { chatScroll.current?.scrollTo(1000000); }, [messages, current.running, current.lines.length, current.card]);

  const sendOrder = (raw, vocal = false) => {
    const order = String(raw || '').trim();
    if (!order || current.running || !hands.alma?.use) return;
    if (startAlmaOrder(order, '', messages.slice(-6))) {
      setTraceOpen(true);
      if (vocal) voiceReply.current = true;
      setMessages((items) => [...items, { role: 'user', text: order }]);
      setText('');
      addedEnd.current = null;
    }
  };
  const send = () => sendOrder(text);
  const stopVoice = () => stopDictation();
  const toggleVoice = async () => {
    setVoiceError('');
    if (dict.phase === 'listening') { stopVoice(); return; }
    if (!dictationAvailable()) { setVoiceError(t('shell.voice.dictate.noModel')); setVoiceOpen(true); return; }
    voiceText.current = '';
    setVoiceOpen(true);
    const r = await startDictation('alma', lang, ({ text: heard, final }) => {
      if (heard) voiceText.current += `${voiceText.current ? ' ' : ''}${heard}`;
      if (final) {
        const transcript = voiceText.current.trim();
        if (transcript) sendOrder(transcript, true);
        else setVoiceError(t('shell.voice.dictate.failed'));
      }
    });
    if (!r.ok) setVoiceError(t(r.key));
  };
  useEffect(() => () => { if (dictation.get().phase === 'listening') cancelDictation(); }, []);
  const clearConversation = () => {
    if (current.running) return;
    newAlmaConversation();
    setMessages([]);
    setText('');
    addedEnd.current = current.end;
  };
  const model = almaHandsModel();
  const active = !!hands.alma?.use && !!hands.on && !hands.hold && !!model;
  const inactiveReason = !hands.on
    ? t('hands.alma.end.off', { where: t('settings.section.ai') })
    : hands.hold
      ? t('hands.paused.detail')
      : !hands.alma?.use
        ? t('hands.alma.end.almaOff', { setting: t('hands.settings.almaUse'), where: t('hands.alma.title') })
        : t('hands.settings.almaNeedsModel');
  const goSettings = () => wm.open('settings', { args: { section: 'ai' } });
  const cloud = model.startsWith('cloud.');
  const modelName = model ? model.replace(/^cloud\./, '').replace(/^([^.]+)\./, '$1 · ') : '';
  const modelOptions = (engine.models || []).map((m) => [String(m.id), `${m.name || m.id}${String(m.id).startsWith('cloud.') ? ' · cloud' : ' · local'}`]);

  return (
    <View style={{ flex: 1, minWidth: 0, minHeight: 0, backgroundColor: theme.windowBg }}>
      <View style={{ height: 62, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20,
        borderBottom: `1px solid ${theme.separator}`, backgroundColor: theme.mode === 'dark' ? theme.sidebarBg : theme.windowBg }}>
        <Icon size={36} />
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text style={{ fontSize: 17, fontWeight: 700, color: theme.text }}>{t('hands.alma.title')}</Text>
          {model ? <Text style={{ fontSize: 11, color: theme.textDim, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {`${cloud ? '☁' : '◉'}  ${modelName}`}
          </Text> : null}
        </View>
        {modelOptions.length ? <Dropdown small width={230} value={model} options={modelOptions} onChange={(id) => setSentinelaPrefs({ model: id })} /> : null}
        {current.running ? <Button label={t('hands.banner.stop')} onClick={stopAlma} /> : null}
        {messages.length ? <Button label={t('hands.alma.new')} plain disabled={current.running} onClick={clearConversation} /> : null}
      </View>

      <View style={{ flex: 1, minHeight: 0, alignItems: 'center' }}>
        <ScrollView scrollRef={chatScroll} style={{ width: '100%', maxWidth: 820, flex: 1, minHeight: 0 }}>
          <View style={{ paddingHorizontal: 24, paddingTop: messages.length ? 28 : 0, paddingBottom: 28, gap: 24, minHeight: '100%', justifyContent: messages.length ? 'flex-start' : 'center' }}>
            {!active ? (
              <View style={{ alignSelf: 'center', width: '100%', maxWidth: 680, padding: 16, borderRadius: 14,
                backgroundColor: theme.control, gap: 10 }}>
                <Text style={{ color: theme.text, lineHeight: 1.45 }}>{t('hands.alma.intro')}</Text>
                <Text style={{ fontSize: 12, color: theme.textDim, lineHeight: 1.4 }}>{inactiveReason}</Text>
                <View style={{ flexDirection: 'row', gap: 8 }}><Button label={t('settings.section.ai')} onClick={goSettings} /></View>
              </View>
            ) : null}
            {!messages.length && !current.running ? (
              <View style={{ alignSelf: 'center', alignItems: 'center', gap: 14, maxWidth: 540, paddingHorizontal: 20 }}>
                <Icon size={64} />
                <Text style={{ fontSize: 26, fontWeight: 700, color: theme.text, textAlign: 'center' }}>{t('hands.alma.title')}</Text>
                <Text style={{ color: theme.textDim, textAlign: 'center', lineHeight: 1.5 }}>{t('hands.alma.intro')}</Text>
              </View>
            ) : null}
            {messages.map((message, i) => <ConversationMessage key={`${i}:${message.role}`} message={message} theme={theme} />)}
            {current.running || (current.end && messages.length) ? (
              <View style={{ width: '100%', flexDirection: 'row', alignItems: 'flex-start', gap: 12 }}>
                <Icon size={28} />
                <View style={{ flex: 1, minWidth: 0, gap: 9, paddingTop: 3 }}>
                  <ThinkingCard theme={theme} current={current} open={traceOpen} onToggle={() => setTraceOpen((v) => !v)} />
                </View>
              </View>
            ) : null}
            {current.card ? <Approval card={current.card} /> : null}
          </View>
        </ScrollView>

        <View style={{ width: '100%', maxWidth: 820, paddingHorizontal: 18, paddingTop: 10, paddingBottom: 14, borderTop: `1px solid ${theme.separator}` }}>
          {voiceOpen ? <View style={{ alignSelf: 'center', width: '100%', maxWidth: 500, alignItems: 'center', gap: 10, padding: 16, marginBottom: 10,
            borderRadius: 20, border: `1px solid ${theme.separator}`, backgroundColor: theme.mode === 'dark' ? theme.sidebarBg : theme.windowBg }}>
            <View style={{ width: 74, height: 74, borderRadius: 40, alignItems: 'center', justifyContent: 'center',
              background: dict.phase === 'listening' ? 'radial-gradient(circle, #ff8292, #e33d68 62%, #8f2146)' : 'radial-gradient(circle, #d7b5ff, #8051d7 62%, #493078)',
              boxShadow: dict.phase === 'listening' ? '0 0 24px rgba(240,70,110,0.42)' : '0 0 22px rgba(130,80,220,0.34)' }}>
              <Text style={{ color: '#fff', fontSize: 28 }}>{dict.phase === 'listening' ? '◖' : '●'}</Text>
            </View>
            <Text style={{ color: theme.text, fontWeight: 600 }}>{dict.phase === 'listening' ? t('mail.dictate.listening', { time: `${dict.seconds || 0}s` }) : t('hands.alma.title')}</Text>
            {voiceError ? <Text style={{ color: theme.textDim, fontSize: 12 }}>{voiceError}</Text> : null}
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Button primary label={dict.phase === 'listening' ? t('mail.dictate.stop') : t('mail.dictate.start')} onClick={toggleVoice} />
              {dict.phase === 'listening' ? <Button label={t('mail.dictate.cancel')} onClick={() => { cancelDictation(); voiceText.current = ''; }} /> : null}
              <Button plain label="Fermer" onClick={() => { if (dict.phase === 'listening') cancelDictation(); setVoiceOpen(false); }} />
            </View>
          </View> : null}
          <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 9, padding: 7, borderRadius: 18,
            backgroundColor: theme.inputBg, border: `1px solid ${theme.separator}`, boxShadow: theme.mode === 'dark' ? '0 3px 14px rgba(0,0,0,0.18)' : '0 3px 14px rgba(0,0,0,0.07)' }}>
            <TextArea value={text} onChange={(v) => setText(String(v).slice(0, ALMA_ORDER_MAX))} placeholder={t('hands.alma.placeholder')}
              onSubmit={send} submitOnEnter spellCheck={false} minRows={2} accessibilityLabel={t('hands.alma.placeholder')}
              style={{ flex: 1, minWidth: 0, minHeight: 42, padding: 8, border: '0px solid transparent', backgroundColor: 'transparent' }} />
            <Button label="" icon="🎙" accessibilityLabel={t('mail.dictate.start')} disabled={!active || current.running} onClick={toggleVoice}
              style={{ width: 36, height: 36, paddingHorizontal: 0, borderRadius: 14 }} />
            <Button icon={current.running ? '■' : '↑'} label="" accessibilityLabel={current.running ? t('hands.banner.stop') : t('hands.alma.send')}
              primary style={{ width: 36, height: 36, paddingHorizontal: 0, borderRadius: 14 }}
              disabled={!current.running && (!active || !text.trim())} onClick={current.running ? stopAlma : send} />
          </View>
        </View>
      </View>
    </View>
  );
}
