// The owner's decision on one finding or proposal: fix it, file an issue, ignore it. The same buttons on the building
// card and in the window of an assessment.
import type { App } from '../app/app';
import type { FindingAction, FindingRow } from '../logic/findings';
import { h } from './dom';

export function decisionButtons(app: App, r: FindingRow, act: (a: FindingAction) => void): HTMLElement[] {
  if (r.state === 'ordered') return [h('span', { class: 'fx-done' }, r.note)];
  const btn = (label: string, title: string, a: FindingAction, cls = '') => h('button', { class: 'fx-b ' + cls, type: 'button', disabled: app.findings.busy !== null, title,
    'aria-label': `${label}: ${r.name}`, onclick: () => act(a) }, label);
  const mute = !!app.source.ignoreFinding;
  if (r.state === 'ignored') return mute ? [btn('Przywróć', 'Wróć do listy', 'ignore')] : [];
  return [...(app.source.orderFinding ? [btn(r.go ?? 'Popraw', 'Friday założy issue i od razu zleci poprawkę', 'fix', 'go'), btn('Issue', 'Tylko issue na GitHubie', 'issue')] : []),
    ...(mute ? [btn('Ignoruj', 'Nie pokazuj tego więcej (tylko w Code City)', 'ignore', 'mute')] : [])];
}
