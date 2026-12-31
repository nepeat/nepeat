import type { Admin, AdminEnd, AdminJob, Connection } from '../../src/shared/types.js';

export function createAdmin(connections: Connection[]) {
  const data: Admin = {
    services: { API: true, Database: true, Records: true, Reader: true, Tagger: true },
    queue: { waiting: 7, running: 2, givenUp: 2, oldest: 126 },
    failed: [
      { id: 'warranty', stage: 'Reading pages', retrying: false },
      { id: '501aae44-09da-4c40-b6c1-c21330ebe30e', stage: 'Making a PDF', retrying: false, state: 'failed', photos: 8, age: 5400 },
      { id: 'e5237fbe-53e8-48c0-a99c-7c4f232fbb91', stage: 'Joining photos', retrying: false, state: 'waiting', photos: 3, age: 126 },
    ],
    budget: {
      month: '2026-12', limit: 5, used: 2.84, held: .18, refused: 0,
      days: [
        { date: '2026-12-25', tag: .83, search: .04, sonnet: .10, held: 0, refused: 0 },
        { date: '2026-12-26', tag: .29, search: .11, sonnet: .24, held: 0, refused: 0 },
        { date: '2026-12-28', tag: .67, search: .13, sonnet: .05, held: .18, refused: 0 },
      ],
    },
    papers: {
      count: 138, pages: 1276, bytes: 319_351_220, unknownBytes: 3,
      kind: { Bill: 66, Letter: 32, Manual: 21, Warranty: 19 },
      year: { '2026': 57, '2025': 49, '2024': 11, Undated: 21 },
      source: { Screen: 102, Assistant: 12, 'File-in': 24 },
      questions: { date: 5, sender: 3, amount: 1 },
      accuracy: [
        { by: 'Reader 3 · Haiku 2', field: 'date', right: 41, corrected: 45 },
        { by: 'Reader 3 · Haiku 2', field: 'sender', right: 33, corrected: 40 },
        { by: 'Reader 2 · Rules 1', field: 'date', right: 12, corrected: 19 },
      ],
    },
    people: [
      {
        email: 'sam@example.invalid', admin: true, connections,
        sessions: [
          { id: 'here', start: '2026-12-28T13:51:00Z', expires: '2027-01-27T13:51:00Z', current: true },
          { id: 'away', start: '2026-12-23T10:30:00Z', expires: '2027-01-22T10:30:00Z', current: false },
        ],
      },
      { email: 'lee@example.invalid', admin: false, connections: [], sessions: [] },
    ],
    refused: 2,
  };
  function act(body: AdminJob | AdminEnd, exists: (id: string) => boolean) {
    const { action, id } = body;
    if (action === 'session' || action === 'connection') {
      for (const person of data.people) {
        const list = action === 'session' ? person.sessions : person.connections;
        const index = list.findIndex(one => one.id === id);
        if (index >= 0) {
          list.splice(index, 1);
          return { count: 1 };
        }
      }
      return { count: 0 };
    }
    const retry = action === 'retry' || action === 'retryPhotos';
    if (!retry && action !== 'read' && action !== 'tag') return 400;
    const failed = data.failed.findIndex(item => item.id === id && !!item.photos === (action === 'retryPhotos'));
    if (retry ? failed < 0 : id !== undefined && !exists(id)) return 404;
    const count = id === undefined ? data.papers.count : 1;
    if ('expected' in body) {
      if (body.expected !== count) return 409;
      data.queue.waiting += count;
      if (retry) {
        if (action === 'retryPhotos') data.failed[failed]!.state = 'waiting';
        else data.failed.splice(failed, 1);
        data.queue.givenUp--;
      }
    }
    return { count, usd: count * .012048 };
  }
  return { data, act };
}
