import { api } from '../http/client.js';
import { $, h, setMain } from '../components/dom.js';
import { ago } from '../lib/format.js';
import { isStaff } from '../state/store.js';

// Client communication overview.

// ---------- conversations ----------
export async function viewConversations(main, token) {
  const res = await api('GET', '/api/conversations');
  const staff = isStaff();
  const waiting = (i) => {
    if (i.status === 'Closed' || i.status === 'Resolved') return h('span', { class: 'pill closed', text: 'Closed' });
    if (i.waitingOn === 'team') return h('span', { class: 'pill waiting', text: staff ? 'Waiting for our reply' : 'Waiting for support' });
    return h('span', { class: 'pill active', text: staff ? 'Waiting for client' : 'Waiting for you' });
  };
  const list = res.items.length ? h('div', { class: 'thread-list' }, res.items.map((i) => h('a', { class: 'thread', href: '#/issues/' + i.key },
    h('div', { class: 'row' }, h('span', { class: 'id', text: i.key }), h('strong', { text: i.title }), h('span', { class: 'spacer' }), waiting(i)),
    h('div', { class: 'small muted', text: `${i.orgName} · ${i.status}${staff && i.assignee ? ' · ' + i.assignee.name : ''}` }),
    h('div', { class: 'last', text: i.lastMessage ? `${i.lastMessage.author}: ${i.lastMessage.body}` : 'No messages yet.' }),
    h('div', { class: 'small muted', text: i.lastMessage ? `Last message ${ago(i.lastMessage.at)}` : '' })))) : h('div', { class: 'empty', text: 'No conversations yet.' });
  setMain(main, token,
    h('div', { class: 'page-head' }, h('div', null, h('h1', { text: staff ? 'Client communication' : 'Conversations' }),
      h('p', { text: 'Each thread shows the latest client-visible message and who needs to act next.' }))),
    list);
}
