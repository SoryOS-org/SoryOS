// Hermes Agent — assistant personnel natif SoryOS
// Hérite automatiquement des thèmes du système via @lordos/sdk useTheme hook
import { View, Text, useTheme, useKeyboard, t as tr, useAppWindow, useAppsOff, useLauncherApps, SkinRegion, useSkinned, formatError } from '@lordos/sdk';
import { useRef, useState, useEffect } from 'react';

// Translations for the app name and basic strings
const APP_NAME = tr('hermes-agent.name');
const APP_DESC = tr('hermes-agent.description');

// Helper to format responses from the assistant
const formatResponse = (text) => {
  const lines = text.split('\n').slice(0, 10).map(l => l.trim()).filter(l => l.length > 0);
  return lines.join('\n');
};

export default function HermesAgent() {
  const theme = useTheme();
  const [message, setMessage] = useState('');
  const [conversation, setConversation] = useState([]);
  const [loading, setLoading] = useState(false);
  const windowRef = useAppWindow();

  // Handle keyboard input
  useKeyboard((e) => {
    const key = e.key || e.char || '';
    if (key === 'Enter' && message.trim()) {
      const userMsg = { role: 'user', content: message };
      setConversation(prev => [...prev, userMsg]);
      setMessage('');
      setLoading(true);
      
      // In a real implementation, this would call the Hermes Agent backend
      // For now, simulate a response
      setTimeout(() => {
        const assistantMsg = { role: 'assistant', content: `✓ Commande reçue : "${message.trim()}"\nL'assistant Hermes Agent traite votre demande dans la session SoryOS active.` };
        setConversation(prev => [...prev, assistantMsg]);
        setLoading(false);
      }, 500);
    } else if (key === 'Escape') {
      // Close the window
      if (windowRef?.close) windowRef.close();
    }
  });

  const sendMessage = () => {
    if (!message.trim()) return;
    const userMsg = { role: 'user', content: message };
    setConversation(prev => [...prev, userMsg]);
    setMessage('');
    setLoading(true);
    
    setTimeout(() => {
      const assistantMsg = { role: 'assistant', content: `✓ "${message.trim()}" traité par Hermes Agent\nMode: session locale SoryOS | Contrôle: Hands MCP | Thème: ${theme.mode}` };
      setConversation(prev => [...prev, assistantMsg]);
      setLoading(false);
    }, 500);
  };

  // Window controls
  const handleClose = () => {
    if (windowRef?.close) windowRef.close();
  };

  return (
    <View style={{ flex: 1, padding: 24, backgroundColor: theme.mode === 'dark' ? '#1a1a2e' : '#fafafa', color: theme.text }}>
      <View style={{ borderBottom: `1px solid ${theme.border}`, marginBottom: 24, paddingBottom: 12 }}>
        <Text style={{ fontSize: 32, fontWeight: 600, color: theme.accent, marginBottom: 4 }}>{APP_NAME}</Text>
        <Text style={{ fontSize: 14, color: theme.textDim }}>{APP_DESC}</Text>
      </View>
      
      <SkinRegion app="hermes-agent" region="conversation" style={{ height: 400, overflow: 'auto', marginBottom: 24, backgroundColor: theme.mode === 'dark' ? '#2a2a3e' : '#fff', borderRadius: 8 }}>
        {conversation.map((msg, i) => (
          <View key={i} style={{ marginBottom: 12, padding: 12, borderRadius: 8, backgroundColor: theme.mode === 'dark' ? '#3a3a4e' : '#f5f5f7', width: '100%' }}>
            <Text style={{ fontWeight: 500, color: theme.accent, fontSize: 12 }}>{msg.role === 'user' ? 'Vous' : 'Hermes'}</Text>
            <Text style={{ fontSize: 14, color: theme.text, whiteSpace: 'pre-wrap' }}>{msg.content}</Text>
          </View>
        ))}
        {loading && (
          <View style={{ padding: 12, textAlign: 'center', color: theme.textDim }}>
            <Text>⏳ En traitement...</Text>
          </View>
        )}
      </SkinRegion>
      
      <View style={{ display: 'flex', gap: 12, borderTop: `1px solid ${theme.border}`, paddingTop: 12 }}>
        <View style={{ flex: 1, backgroundColor: theme.mode === 'dark' ? '#3a3a4e' : '#fff', borderRadius: 20, padding: 12, border: `1px solid ${theme.border}` }}>
          <View style={{ display: 'flex', gap: 8 }}>
            <input
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && sendMessage()}
              placeholder={tr('hermes-agent.placeholder')}
              style={{ flex: 1, background: 'none', border: 'none', color: theme.text, fontSize: 14 }}
            />
            <button
              onClick={sendMessage}
              style={{
                width: 48, height: 48, borderRadius: 12, backgroundColor: theme.accent, display: 'flex', alignItems: 'center', justifyContent: 'center',
                color: '#fff', fontSize: 18, border: 'none', cursor: 'pointer'
              }}
            >
              ▶
            </button>
          </View>
        </View>
        <button
          onClick={handleClose}
          style={{
            width: 48, height: 48, borderRadius: 12, backgroundColor: theme.mode === 'dark' ? '#555' : '#eee', display: 'flex', alignItems: 'center', justifyContent: 'center',
            color: '#333', fontSize: 18, border: 'none', cursor: 'pointer'
          }}
        >
          ✕
        </button>
      </View>
    </View>
  );
}

// Translation keys - these would be in the locale files normally
HermesAgent.translations = {
  'fr': {
    'hermes-agent.name': 'Hermes Agent',
    'hermes-agent.description': 'Assistant personnel intelligent pour SoryOS',
    'hermes-agent.placeholder': 'Tapez votre demande ou parlez...'
  },
  'es': {
    'hermes-agent.name': 'Agente Hermes',
    'hermes-agent.description': 'Asistente personal inteligente para SoryOS',
    'hermes-agent.placeholder': 'Escriba su consulta o hable...'
  },
  'pt': {
    'hermes-agent.name': 'Agente Hermes',
    'hermes-agent.description': 'Assistente pessoal inteligente para o SoryOS',
    'hermes-agent.placeholder': 'Digite sua pergunta ou fale...'
  }
};