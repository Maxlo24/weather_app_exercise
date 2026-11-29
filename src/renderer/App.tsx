import { useEffect, useRef, useState } from 'react';
import { ArrowRight, ArrowUp, Check, ChevronRight, CloudSun, Globe2, History, LoaderCircle, MapPin, MessageSquare, Plus, Settings2, ShieldCheck, Square, TriangleAlert, X } from 'lucide-react';
import type { AgentReply, ConversationMessage, ConversationSummary, LocationCandidate, Settings as SettingsValue, WeatherResult } from '../shared/types';
import { Settings } from './Settings';
import { ResultHeading, WeatherCards } from './WeatherCards';
import { LocationMap } from './LocationMap';
import { ConversationList, Conversations } from './Conversations';

export function PixelMark({ large = false }: { large?: boolean }) {
  return <span className={`pixel-mark ${large ? 'large' : ''}`} aria-hidden="true">{[1, 0, 0, 1, 1, 1, 1, 1, 1, 0, 0, 1, 1, 0, 0, 1].map((on, index) => <i key={index} style={{ opacity: on }} />)}</span>;
}
export function App() {
  const [settings, setSettings] = useState<SettingsValue>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [messages, setMessages] = useState<ConversationMessage[]>([]);
  const [input, setInput] = useState('');
  const [result, setResult] = useState<WeatherResult | null>(null);
  const [savedResult, setSavedResult] = useState(false);
  const [busy, setBusy] = useState(false);
  const [opening, setOpening] = useState(false);
  const [stage, setStage] = useState('Understanding your question');
  const [appError, setAppError] = useState('');
  const [notice, setNotice] = useState('');
  const [pendingId, setPendingId] = useState<string>();
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [deletingId, setDeletingId] = useState<string>();
  const currentId = useRef<string | null>(null);
  const openingId = useRef<string | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const generation = useRef(0), historyGeneration = useRef(0), alive = useRef(true);
  const started = messages.length > 0;
  const currentTitle = conversations.find(c => c.id === conversationId)?.title;
  const errorText = (error: unknown) => error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : 'Something went wrong. Please retry.';
  function activate(id: string | null) { currentId.current = id; setConversationId(id); }
  async function reloadHistory() {
    const version = ++historyGeneration.current;
    try { const value = await window.homeAgent.listConversations(); if (alive.current && version === historyGeneration.current) setConversations(value); }
    catch (error) { if (alive.current && version === historyGeneration.current) setAppError(errorText(error)); }
  }
  useEffect(() => {
    alive.current = true;
    if (!window.homeAgent) { setAppError('The desktop connection is unavailable. Start the app with npm run dev.'); return; }
    window.homeAgent.getSettings().then(value => { if (alive.current) setSettings(value); }).catch(error => { if (alive.current) setAppError(errorText(error)); });
    void reloadHistory();
    const unsubscribe = window.homeAgent.onProgress(progress => { if (progress.conversationId === currentId.current) setStage(progress.detail); });
    return () => { alive.current = false; generation.current++; unsubscribe(); };
  }, []);
  useEffect(() => { const list = end.current?.parentElement; list?.scrollTo?.({ top: list.scrollHeight, behavior: 'auto' }); }, [messages, busy]);
  useEffect(() => {
    const list = end.current?.parentElement;
    if (!list || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => list.scrollTo({ top: list.scrollHeight, behavior: 'auto' }));
    observer.observe(list); return () => observer.disconnect();
  }, [started]);
  const profile = settings?.providers.find(p => p.id === settings.activeProviderId);
  const configured = Boolean(profile && (profile.hasKey || /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/)/.test(profile.baseURL)));
  function addReply(reply: AgentReply) {
    const id = crypto.randomUUID();
    setMessages(current => [...current, { id, role: 'assistant', text: reply.text, ...(reply.kind === 'clarification' ? { candidates: reply.candidates } : {}), ...(reply.kind === 'weather' ? { resultId: reply.result.id } : {}) }]);
    if (reply.kind === 'weather') { setResult(reply.result); setSavedResult(false); setPendingId(undefined); }
    if (reply.kind === 'clarification') setPendingId(id);
  }
  function beginRequest() {
    const version = ++generation.current;
    setBusy(true); setStage('Understanding your question'); setResult(null); setSavedResult(false); setNotice(''); setAppError('');
    return version;
  }
  async function perform(version: number, id: string, operation: () => Promise<AgentReply>) {
    try { const reply = await operation(); if (version === generation.current && currentId.current === id) addReply(reply); }
    catch (error) { if (version === generation.current && currentId.current === id) setMessages(current => [...current, { id: crypto.randomUUID(), role: 'assistant', text: errorText(error), error: true }]); }
    finally {
      if (version === generation.current) { setBusy(false); setTimeout(() => inputRef.current?.focus(), 0); }
      void reloadHistory();
    }
  }
  async function cancelCurrent(id = currentId.current) {
    if (!id) {
      generation.current++; setBusy(false);
      setMessages(current => [...current, { id: crypto.randomUUID(), role: 'assistant', text: 'Request canceled.', error: true }]);
      return;
    }
    try { await window.homeAgent.cancel(id); } catch (error) { setAppError(errorText(error)); }
  }
  function goHome() {
    generation.current++;
    if (busy && currentId.current) void cancelCurrent();
    activate(null); openingId.current = null; setMessages([]); setInput(''); setResult(null); setSavedResult(false); setPendingId(undefined);
    setBusy(false); setOpening(false); setHistoryOpen(false); setNotice('');
    void reloadHistory(); setTimeout(() => inputRef.current?.focus(), 0);
  }
  async function openConversation(id: string) {
    const version = ++generation.current;
    if (busy && currentId.current) void cancelCurrent();
    activate(null); openingId.current = id; setMessages([]); setResult(null); setInput(''); setPendingId(undefined); setBusy(false); setOpening(true); setHistoryOpen(false); setNotice('');
    try {
      const chat = await window.homeAgent.getConversation(id);
      if (version !== generation.current) return;
      activate(chat.id); setMessages(chat.messages); setResult(chat.result); setSavedResult(Boolean(chat.result)); setPendingId(chat.pendingId);
      setTimeout(() => inputRef.current?.focus(), 0);
    } catch (error) { if (version === generation.current) setAppError(errorText(error)); }
    finally { if (version === generation.current) { openingId.current = null; setOpening(false); } }
  }
  async function removeConversation(id: string) {
    setDeletingId(id);
    try {
      await window.homeAgent.deleteConversation(id);
      if (currentId.current === id || openingId.current === id) goHome();
      await reloadHistory(); setNotice('Conversation deleted.');
    } catch (error) { setAppError(errorText(error)); }
    finally { setDeletingId(undefined); }
  }
  async function send(text = input) {
    if (!text.trim() || busy || opening || !settings) return;
    const version = beginRequest();
    setInput(''); setPendingId(undefined);
    setMessages(current => [...current, { id: crypto.randomUUID(), role: 'user', text: text.trim() }]);
    let id = currentId.current;
    if (!id) {
      try {
        const chat = await window.homeAgent.createConversation();
        if (version !== generation.current) { void window.homeAgent.deleteConversation(chat.id).catch(() => {}); return; }
        id = chat.id; activate(id);
      } catch (error) {
        if (version === generation.current) {
          setMessages([]); setInput(text); setBusy(false);
          setAppError(`Could not create the conversation. Your question is ready to retry. ${errorText(error)}`);
          setTimeout(() => inputRef.current?.focus(), 0);
        }
        return;
      }
    }
    if (!configured) setSettingsOpen(true);
    const activeId = id;
    await perform(version, activeId, () => window.homeAgent.sendMessage(text.trim(), activeId));
  }
  async function choose(candidate: LocationCandidate) {
    const id = currentId.current; if (busy || !id) return;
    setPendingId(undefined); setMessages(current => [...current, { id: crypto.randomUUID(), role: 'user', text: candidate.label }]);
    await perform(beginRequest(), id, () => window.homeAgent.selectLocation(candidate.id, id));
  }
  function saved(value: SettingsValue) {
    const refresh = result && settings?.units !== value.units, id = currentId.current;
    setSettings(value); setSettingsOpen(false);
    if (refresh && id) void perform(beginRequest(), id, () => window.homeAgent.refreshWeather(id));
  }
  const composer = <form className={`composer ${started ? 'compact' : ''}`} onSubmit={event => { event.preventDefault(); void send(); }}><textarea ref={inputRef} aria-label="Message" placeholder={started ? 'Ask a follow-up…' : 'What would you like to know?'} value={input} maxLength={4000} rows={2} disabled={busy || opening || !settings} onChange={event => setInput(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }} /><div className="composer-bottom"><span><Globe2 size={14} />{started ? 'Weather, grounded in live data' : 'Connected to the world outside'}</span>{busy ? <button type="button" className="send-button cancel-button" aria-label="Cancel request" onClick={() => void cancelCurrent()}><Square size={15} fill="currentColor" /></button> : <button type="submit" className="send-button" aria-label="Send message" disabled={!settings || opening}><ArrowUp size={19} /></button>}</div></form>;
  return <div className={`app ${started ? 'has-conversation' : ''}`}>
    <header className="toolbar"><a className="brand" href="#" onClick={event => { event.preventDefault(); goHome(); }} aria-label="Home Agent"><PixelMark /><span>Home Agent<span className="brand-dot">.</span></span></a><span className="toolbar-divider" /><span className="workspace-label">Your everyday, a little clearer</span><div className="toolbar-actions"><button className="settings-button conversation-nav" aria-label="New conversation" onClick={goHome}><Plus size={16} /><span>New conversation</span></button><button className="settings-button conversation-nav" aria-label="Conversations" onClick={() => setHistoryOpen(true)}><History size={16} /><span>Conversations</span></button><span className="provider-indicator"><span className={`status-dot ${configured ? '' : 'muted'}`} />{configured ? profile?.name : 'No model connected'}</span><button className="settings-button" aria-label="Settings" onClick={() => setSettingsOpen(true)} disabled={!settings || busy || opening}><Settings2 size={16} /><span>Settings</span></button></div></header>
    {appError && <div className="app-error" role="alert"><TriangleAlert size={16} />{appError}</div>}
    {!started ? <main className="welcome"><div className="welcome-content"><div className="hero-mark"><PixelMark large /><span className="hero-spark">✦</span></div><div className="welcome-eyebrow">A GOOD DAY STARTS WITH A LITTLE CLARITY</div><h1>Ask anything to your home agent</h1><p className="hero-description">A forecast for your plans. A little context for your day.<br />Just ask — we’ll take it from here.</p>{composer}<div className="suggestion-label">A few things you can ask</div><div className="suggestions">{['How cold is it in Paris?', 'Rain in New York tomorrow?', 'Weather in Tokyo today'].map((text, index) => <button onClick={() => void send(text)} key={text} disabled={!settings || busy || opening}>{index === 0 ? <CloudSun size={15} /> : index === 1 ? <Globe2 size={15} /> : <MapPin size={15} />}{text}<ArrowRight size={13} /></button>)}</div><div className="welcome-trust"><ShieldCheck size={14} />Real sources. Clear locations. No weather guesswork.</div>{conversations.length > 0 && <section className="recent-conversations" aria-label="Recent conversations"><div className="recent-heading"><h2>Recent conversations</h2><button className="text-button" onClick={() => setHistoryOpen(true)}>View all<ArrowRight size={12} /></button></div><ConversationList conversations={conversations.slice(0, 4)} activeId={conversationId} deletingId={deletingId} onOpen={id => void openConversation(id)} onDelete={id => void removeConversation(id)} /></section>}</div><footer className="welcome-footer"><span><span className="status-dot" />Built for the everyday</span><span>Weather by Open-Meteo <span className="footer-dot">·</span> Maps by OpenStreetMap</span><span className="version">HOME AGENT / 01</span></footer></main> : <main className="workspace">
      <section className="results-panel" aria-label="Weather results">{result ? <><ResultHeading result={result} saved={savedResult} /><WeatherCards result={result} saved={savedResult} /><LocationMap location={result.location} /><div className="data-source"><span><Check size={12} />Same source. Same numbers. In your chat and cards.</span><span>Open-Meteo · Retrieved {new Date(result.retrievedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' })}</span></div></> : <div className="empty-results"><div className={`empty-weather-symbol ${busy ? 'loading' : ''}`}><CloudSun size={65} strokeWidth={1} />{busy && <span />}</div><div className="eyebrow">{busy ? 'PUTTING YOUR FORECAST TOGETHER' : pendingId ? 'LET’S FIND THE RIGHT PLACE' : 'YOUR WEATHER WORKSPACE'}</div><h2>{busy ? stage : pendingId ? 'A little more direction.' : 'A clearer outlook starts here.'}</h2><p>{busy ? 'Checking the details, so you can plan your day.' : pendingId ? 'Choose a location in the conversation to see its weather and map.' : 'Your current conditions, forecast, and map will appear here.'}</p>{busy && <div className="loading-steps"><span className="done"><Check size={13} />Your question</span><ChevronRight size={12} /><span className={stage.includes('location') ? 'active' : ''}>Location</span><ChevronRight size={12} /><span className={stage.includes('weather') ? 'active' : ''}>Forecast</span></div>}<div className="empty-modules"><div /><div /><div /></div></div>}</section>
      <aside className="chat-panel"><div className="chat-header"><div><MessageSquare size={17} /><h2>Conversation</h2></div><span className="chat-header-badge" title={currentTitle}>{currentTitle ?? 'HOME AGENT'}</span></div><div className="messages" aria-live="polite" aria-relevant="additions">{messages.map(message => <div key={message.id} className={`message ${message.role} ${message.error ? 'message-error' : ''}`}><div className="message-author">{message.role === 'assistant' ? <><PixelMark /><span>Home Agent</span></> : <><span className="user-avatar">Y</span><span>You</span></>}</div><div className="message-content">{message.error && <TriangleAlert size={16} />}{message.text}</div>{message.candidates && <div className="location-choices">{message.candidates.map(candidate => <button key={candidate.id} onClick={() => void choose(candidate)} disabled={busy || pendingId !== message.id}><MapPin size={15} /><span>{candidate.label}</span><ChevronRight size={14} /></button>)}</div>}{message.resultId && <div className="verified-answer"><Check size={12} />Verified weather data</div>}</div>)}{busy && <div className="agent-thinking" role="status"><PixelMark /><LoaderCircle size={13} className="spin" />{stage}…</div>}<div ref={end} /></div><div className="chat-composer">{composer}<div className="chat-disclaimer">Forecasts can change. We’ll always show the source.</div></div></aside>
    </main>}
    {notice && <div className="conversation-notice" role="status"><Check size={14} />{notice}<button className="icon-button" aria-label="Dismiss notification" onClick={() => setNotice('')}><X size={13} /></button></div>}
    {historyOpen && <Conversations conversations={conversations} activeId={conversationId} deletingId={deletingId} onOpen={id => void openConversation(id)} onDelete={id => void removeConversation(id)} onNew={goHome} onClose={() => setHistoryOpen(false)} />}
    {settingsOpen && settings && <Settings value={settings} onClose={() => setSettingsOpen(false)} onSave={saved} />}
  </div>;
}
