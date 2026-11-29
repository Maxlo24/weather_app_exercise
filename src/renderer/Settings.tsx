import { useEffect, useRef, useState } from 'react';
import { Check, CheckCircle2, ChevronDown, KeyRound, ListRestart, LoaderCircle, Plus, Radio, ShieldCheck, Trash2, X } from 'lucide-react';
import type { ProviderModel, ProviderProfile, Settings as SettingsValue } from '../shared/types';

const selectable = (model: ProviderModel) => model.supportsChat !== false && model.supportsTools !== false;

export function Settings({ value, onClose, onSave }: { value: SettingsValue; onClose: () => void; onSave: (value: SettingsValue) => void }) {
  const [draft, setDraft] = useState<SettingsValue>(() => structuredClone(value));
  const [selected, setSelected] = useState(value.activeProviderId);
  const [notice, setNotice] = useState('');
  const [failed, setFailed] = useState(false);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(false);
  const [modelLists, setModelLists] = useState<Record<string, ProviderModel[]>>({});
  const [manual, setManual] = useState<Record<string, boolean>>({});
  const requestVersion = useRef(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const profile = draft.providers.find(p => p.id === selected) ?? draft.providers[0];
  const models = modelLists[profile.id];
  const busy = testing || saving || loading;

  useEffect(() => {
    const element = dialog.current;
    const previous = document.activeElement as HTMLElement;
    if (typeof element?.showModal === 'function') element.showModal();
    else element?.setAttribute('open', '');
    return () => { requestVersion.current++; previous?.focus(); };
  }, []);

  function update(patch: Partial<ProviderProfile>) {
    setNotice(''); setFailed(false);
    const connectionChanged = 'baseURL' in patch || 'apiKey' in patch || 'type' in patch;
    if (connectionChanged) {
      requestVersion.current++;
      setModelLists(current => { const next = { ...current }; delete next[profile.id]; return next; });
      const deletingSavedKey = patch.apiKey === '' && profile.hasKey && !('baseURL' in patch) && !('type' in patch);
      patch = { ...patch, model: deletingSavedKey ? profile.model : '' };
    }
    setDraft(current => ({ ...current, providers: current.providers.map(p => p.id === profile.id ? { ...p, ...patch } : p) }));
  }

  function add() {
    if (draft.providers.length >= 8) return;
    const id = crypto.randomUUID();
    setDraft(current => ({ ...current, providers: [...current.providers, { id, name: 'Custom provider', type: 'custom', model: '', baseURL: 'https://api.openai.com/v1' }] }));
    setSelected(id); setNotice(''); setFailed(false);
  }

  async function loadModels() {
    const version = ++requestVersion.current;
    setLoading(true); setFailed(false); setNotice('');
    try {
      const available = await window.homeAgent.listModels({ id: profile.id, baseURL: profile.baseURL, apiKey: profile.apiKey });
      if (version !== requestVersion.current) return;
      setModelLists(current => ({ ...current, [profile.id]: available }));
      setManual(current => ({ ...current, [profile.id]: false }));
      setDraft(current => ({ ...current, providers: current.providers.map(p => p.id === profile.id ? { ...p, model: available.some(m => m.id === p.model && selectable(m)) ? p.model : '' } : p) }));
      setNotice(`Connected. ${available.length} ${available.length === 1 ? 'model' : 'models'} available. Select a model, then test its tool calling.`);
    } catch (error) {
      if (version !== requestVersion.current) return;
      setModelLists(current => { const next = { ...current }; delete next[profile.id]; return next; });
      setFailed(true); setNotice(error instanceof Error ? error.message : 'Could not load models. Please retry.');
    } finally { if (version === requestVersion.current) setLoading(false); }
  }

  async function test() {
    setTesting(true); setFailed(false); setNotice('');
    try { setNotice(await window.homeAgent.testProvider(profile)); }
    catch (error) { setFailed(true); setNotice(error instanceof Error ? error.message : 'Connection failed.'); }
    finally { setTesting(false); }
  }

  async function save() {
    setSaving(true); setFailed(false);
    try { onSave(await window.homeAgent.saveSettings(draft)); }
    catch (error) { setFailed(true); setNotice(error instanceof Error ? error.message : 'Could not save settings.'); }
    finally { setSaving(false); }
  }

  function trapFocus(event: React.KeyboardEvent) {
    if (event.key === 'Escape' && !testing && !saving) { event.preventDefault(); onClose(); }
    if (event.key !== 'Tab') return;
    const elements = [...(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href]') ?? [])].filter(element => !element.closest('fieldset:disabled'));
    const first = elements[0], last = elements.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  }

  return <div className="modal-backdrop"><dialog ref={dialog} className="settings-dialog" aria-labelledby="settings-title" onKeyDown={trapFocus} onCancel={event => { event.preventDefault(); if (!testing && !saving) onClose(); }}>
    <div className="settings-title">
      <div><div className="eyebrow"><span />MAKE YOURSELF AT HOME</div><h2 id="settings-title">Settings</h2><p>Your model, your preferences.</p></div>
      <button className="icon-button" aria-label="Close settings" onClick={onClose} disabled={testing || saving}><X size={20} /></button>
    </div>
    <div className="settings-body">
      <div className="section-label"><h3>AI provider</h3><button className="text-button" onClick={add} disabled={draft.providers.length >= 8 || busy}><Plus size={14} />Add provider</button></div>
      <div className="provider-selector"><label htmlFor="provider-select">Provider profile</label><div className="select-wrap"><select id="provider-select" value={profile.id} onChange={e => { setSelected(e.target.value); setNotice(''); setFailed(false); }} disabled={busy}>{draft.providers.map(p => <option key={p.id} value={p.id}>{p.name}{p.id === draft.activeProviderId ? ' · Active' : ''}</option>)}</select><ChevronDown size={15} /></div></div>
      <div className="provider-actions">
        <button className={`text-button ${profile.id === draft.activeProviderId ? 'active-provider' : ''}`} disabled={busy} onClick={() => setDraft({ ...draft, activeProviderId: profile.id })}><CheckCircle2 size={14} />{profile.id === draft.activeProviderId ? 'Active provider' : 'Use this provider'}</button>
        {draft.providers.length > 1 && <button className="text-button danger" aria-label="Remove provider" disabled={busy} onClick={() => { const providers = draft.providers.filter(p => p.id !== profile.id); setDraft({ ...draft, providers, activeProviderId: draft.activeProviderId === profile.id ? providers[0].id : draft.activeProviderId }); setSelected(providers[0].id); setNotice(''); }}><Trash2 size={14} />Remove</button>}
      </div>
      <fieldset disabled={busy} className="provider-fields">
        <div className="field-pair">
          <label>Profile name<input value={profile.name} onChange={e => update({ name: e.target.value })} maxLength={80} /></label>
          <label>Provider type<select value={profile.type} onChange={e => update(e.target.value === 'mistral' ? { type: 'mistral', baseURL: 'https://api.mistral.ai/v1', apiKey: '', hasKey: false } : { type: 'custom', baseURL: 'https://api.openai.com/v1', apiKey: '', hasKey: false })}><option value="mistral">Mistral</option><option value="custom">OpenAI compatible</option></select></label>
        </div>
        <label>Base URL<input type="url" value={profile.baseURL} onChange={e => update({ baseURL: e.target.value })} placeholder="https://api.mistral.ai/v1" spellCheck={false} /></label>
        <label>API key<div className="key-field"><KeyRound size={15} /><input type="password" autoComplete="off" value={profile.apiKey ?? ''} onChange={e => update({ apiKey: e.target.value })} placeholder={profile.hasKey && profile.apiKey === undefined ? 'Saved securely · leave blank to keep' : 'Enter API key'} spellCheck={false} /></div></label>
        <div className="key-note"><ShieldCheck size={14} /><span>{value.credentialStorage === 'session' ? 'Encryption unavailable. Keys stay in memory for this session.' : 'Encrypted on this Mac. Your key stays out of the chat.'}</span>{profile.hasKey && <button className="text-button" onClick={() => update({ apiKey: '', hasKey: false })} type="button">Clear key</button>}</div>
      </fieldset>
      <div className="model-discovery">
        <button className="secondary-button" onClick={() => void loadModels()} disabled={busy || !profile.baseURL.trim()}>{loading ? <LoaderCircle size={15} className="spin" /> : <ListRestart size={15} />}{loading ? 'Loading models…' : models ? 'Refresh models' : 'Connect & load models'}</button>
        <span className="field-help">Connect with your URL and key to see available models.</span>
      </div>
      <div className="model-field">
        {manual[profile.id] ? <><label htmlFor="model-id">Model ID</label><input id="model-id" value={profile.model} disabled={busy} onChange={e => update({ model: e.target.value })} placeholder="Enter the exact model ID" spellCheck={false} maxLength={150} /></> : <><label htmlFor="model-select">Model</label><div className="select-wrap"><select id="model-select" value={profile.model} disabled={busy || (!models?.length && !profile.model)} onChange={e => update({ model: e.target.value })}>
          <option value="">{models ? 'Select an available model' : 'Connect to load available models'}</option>
          {!models && profile.model && <option value={profile.model}>{profile.model}</option>}
          {models?.map(model => <option value={model.id} key={model.id} disabled={!selectable(model)}>{model.name && model.name !== model.id ? `${model.name} (${model.id})` : model.id}{!selectable(model) ? ' · No chat/tool support' : ''}</option>)}
        </select><ChevronDown size={15} /></div></>}
        <div className="model-help"><span className="field-help">{models ? 'Tool calling is checked when you test the selected model.' : profile.model ? 'Current model. Connect to refresh available choices.' : 'Choose a model after connecting.'}</span><button className="text-button" disabled={busy} onClick={() => { setManual(current => ({ ...current, [profile.id]: !current[profile.id] })); if (manual[profile.id] && !models?.some(model => model.id === profile.model && selectable(model))) update({ model: '' }); }}>{manual[profile.id] ? 'Choose from model list' : 'Enter model ID manually'}</button></div>
      </div>
      <button className="secondary-button test-button" onClick={test} disabled={busy || !profile.model.trim()}>{testing ? <LoaderCircle size={15} className="spin" /> : <Radio size={15} />}{testing ? 'Testing connection…' : 'Test connection'}</button>
      {notice && <div className={`settings-notice ${failed ? 'error' : ''}`} role="status">{!failed && <Check size={15} />}{notice}</div>}
      <div className="unit-section"><h3>Weather units</h3><div className="unit-options"><button className={draft.units === 'metric' ? 'selected' : ''} onClick={() => setDraft({ ...draft, units: 'metric' })}><strong>°C <span>Celsius</span></strong><small>km/h · millimeters</small></button><button className={draft.units === 'imperial' ? 'selected' : ''} onClick={() => setDraft({ ...draft, units: 'imperial' })}><strong>°F <span>Fahrenheit</span></strong><small>mph · inches</small></button></div></div>
    </div>
    <div className="settings-footer"><button className="text-button" onClick={onClose} disabled={testing || saving}>Cancel</button><button className="primary-button" onClick={save} disabled={busy || draft.providers.some(p => !p.model.trim())}>{saving && <LoaderCircle size={15} className="spin" />}Save settings</button></div>
  </dialog></div>;
}
