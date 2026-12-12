import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renameSession } from '../dist/rename.js';

for (const kind of ['chat', 'terminal', 'split']) {
  test('rename addresses the correct ' + kind + ' and verifies its roster title', async () => {
    const commands = [];
    const id = 'agent-id';
    let title = 'Old title';
    const args = kind === 'chat' ? ['chat', 'rename', '--session', id, '--name', 'New title']
      : ['terminal', kind === 'split' ? 'set-pane-title' : 'rename', '--terminal', 'live-handle', '--title', 'New title'];
    const run = async cmd => {
      commands.push(cmd);
      if (cmd[0] === 'agent') return { orcaSessionId: id, kind: kind === 'chat' ? 'chat' : 'terminal', places: [{paneKey:'tab:leaf',title}] };
      if (cmd[1] === 'list') return {terminals: [
        {tabId:'tab', leafId:'leaf', connected:true, handle:'live-handle'},
        {tabId:kind === 'split' ? 'tab' : 'other', leafId:'neighbor', connected:true, handle:'other-handle'},
      ]};
      assert.deepEqual(cmd,args);
      title = cmd.at(-1);
    };
    assert.deepEqual(await renameSession(id,'New title',run),{id,title:'New title'});
    assert.deepEqual(commands.at(-1), ['agent','show','orca_session_id:'+id]);
  });
}
