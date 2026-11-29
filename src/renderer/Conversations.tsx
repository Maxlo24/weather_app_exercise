import { useEffect, useRef } from 'react';
import { ArrowUpRight, MessageSquare, Plus, Trash2, X } from 'lucide-react';
import type { ConversationSummary } from '../shared/types';

interface HistoryProps {
  conversations: ConversationSummary[]; activeId?: string | null; deletingId?: string;
  onOpen: (id: string) => void; onDelete: (id: string) => void;
}
export function ConversationList({ conversations, activeId, deletingId, onOpen, onDelete }: HistoryProps) {
  return <ul className="conversation-list">{conversations.map(conversation => <li key={conversation.id} className={conversation.id === activeId ? 'active' : ''}>
    <button className="open-conversation" aria-label={`Open conversation: ${conversation.title}`} onClick={() => onOpen(conversation.id)} disabled={conversation.id === deletingId}>
      <MessageSquare size={16} /><span><strong>{conversation.title}</strong><small>{conversation.messageCount} messages <span>·</span> {new Date(conversation.updatedAt).toLocaleDateString([], { month: 'short', day: 'numeric' })}</small></span><ArrowUpRight size={13} />
    </button>
    <button className="delete-conversation icon-button" aria-label={`Delete conversation: ${conversation.title}`} title="Delete conversation" onClick={() => onDelete(conversation.id)} disabled={Boolean(deletingId)}><Trash2 size={14} /></button>
  </li>)}</ul>;
}
export function Conversations({ onClose, onNew, ...props }: HistoryProps & { onClose: () => void; onNew: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement;
    if (typeof dialog.current?.showModal === 'function') dialog.current.showModal(); else dialog.current?.setAttribute('open', '');
    return () => previous?.focus();
  }, []);
  return <div className="modal-backdrop history-backdrop"><dialog ref={dialog} className="history-dialog" aria-labelledby="history-title" onCancel={event => { event.preventDefault(); onClose(); }}>
    <div className="history-heading"><div><div className="eyebrow"><span />PICK UP WHERE YOU LEFT OFF</div><h2 id="history-title">Conversations</h2></div><button className="icon-button" aria-label="Close conversations" onClick={onClose}><X size={20} /></button></div>
    <button className="new-conversation-button secondary-button" onClick={onNew}><Plus size={15} />New conversation</button>
    <div className="history-list-container">{props.conversations.length ? <ConversationList {...props} /> : <div className="history-empty"><MessageSquare size={29} strokeWidth={1} /><p>No conversations yet.</p><span>Start with a question. Your chats will appear here.</span></div>}</div>
    <div className="history-footer">Saved on this Mac. Delete a conversation to remove its history.</div>
  </dialog></div>;
}
