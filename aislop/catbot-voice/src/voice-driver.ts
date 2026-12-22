import { mkdir } from 'node:fs/promises';
import { model, SolSession } from './sol.js';
import { selectProjectModel, workers, type Provider } from './project-models.js';
import { VoiceState } from './voice-state.js';
import type { VoiceHandoff } from './voice-context.js';
import { Watches, type LaunchSelection, type SpokenRoute } from './watches.js';

export function driverChoice(requested?: string, harness?: Provider) {
  const selection = selectProjectModel(harness, requested ?? (harness === 'claude' ? 'opus' : 'sol'));
  return workers.find(w => w.model === selection.model)!;
}

export class VoiceDriver {
  private handoff?: VoiceHandoff;
  private current?: SolSession;
  private changing = false;
  private connecting?: Promise<void>;
  private opening?: SolSession;
  private chosen?: ReturnType<typeof driverChoice>;
  private pending = 0;
  private closed = false;
  state?: VoiceState;
  private controller = '';
  transcriptDirectory = '';
  watches?: Watches;

  constructor(private readonly connect = (selection: ReturnType<typeof driverChoice>) => new SolSession(selection)) {}

  async open(controller: string) {
    this.controller = controller;
    const { directory, base, transcriptDirectory } = SolSession.stateBase(controller);
    this.transcriptDirectory = transcriptDirectory;
    await mkdir(directory, { recursive: true, mode: 0o700 });
    this.watches = new Watches(base + '.watches.sqlite');
    try {
      this.state = new VoiceState(base, model);
      const { model: chosen, handoff } = this.state.driver();
      this.handoff = handoff;
      try { this.chosen = driverChoice(chosen); }
      catch { console.warn('Saved voice execution model is unavailable. Select a model in the call.'); }
    } catch (error) {
      this.close();
      throw error;
    }
  }

  status() {
    const current = this.chosen;
    return current ? { harness: current.agent, model: current.family, version: current.version, connected: this.connected } : null;
  }

  async switch(requested?: string, harness?: Provider, handoff?: VoiceHandoff) {
    if (!requested && !harness) return { error: 'Which execution model or harness would you like?' };
    let chosen;
    try { chosen = driverChoice(requested, harness); }
    catch (error) { return { error: (error as Error).message, active: this.status() }; }
    if (this.closed || this.changing || this.pending) return { error: 'The driver is busy. Try the switch after the current request finishes.', active: this.status() };
    if (this.current?.connected && this.current.selection.model === chosen.model) return { active: this.status() };
    this.changing = true;
    try {
      await this.activate(chosen, true, handoff);
      return { active: this.status() };
    } catch {
      return { error: 'Could not confirm that execution model with its harness.', active: this.status() };
    } finally { this.changing = false; }
  }

  private async activate(chosen: ReturnType<typeof driverChoice>, save: boolean, handoff?: VoiceHandoff) {
    const next = this.connect(chosen);
    this.opening = next;
    let timeout: NodeJS.Timeout | undefined;
    try {
      await Promise.race([next.open(this.controller, this.watches, this.state), new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error('execution harness startup timed out')), 20000);
      })]);
      if (this.closed || !next.connected) throw new Error('driver disconnected');
      if (save) {
        this.state!.saveDriver(chosen.model, handoff);
        this.handoff = handoff;
      }
      this.current?.close();
      this.current = next;
      this.chosen = chosen;
    } catch (error) {
      next.close();
      throw error;
    } finally {
      clearTimeout(timeout);
      this.opening = undefined;
    }
  }

  async ask(request: string, context?: string, progress?: Parameters<SolSession['ask']>[2],
            still?: Parameters<SolSession['ask']>[3], projects?: Parameters<SolSession['ask']>[4],
            route?: SpokenRoute, selection?: LaunchSelection, steer = false): ReturnType<SolSession['ask']> {
    if (!request.trim()) return { steering: 'Ask what the caller meant before handing off work.' };
    if (this.closed || !this.chosen) return { steering: 'The execution harness is unavailable.' };
    if (this.changing) return { steering: 'Wait for the execution model switch to finish, then ask again.' };
    this.pending++;
    try {
      if (!this.current?.connected) {
        this.connecting ??= this.activate(this.chosen, false).finally(() => { this.connecting = undefined; });
        try { await this.connecting; }
        catch { return { steering: 'Could not connect the execution harness. Try again or select another voice execution model.' }; }
      }
      const driver = this.current;
      if (!driver || this.closed) return { steering: 'The execution harness closed.' };
      const handoff = this.handoff;
      const result = await driver.ask(request, context, progress, still, projects, handoff, route, selection, steer);
      if (handoff && this.handoff === handoff && result.reply !== undefined) {
        this.handoff = undefined;
        try { this.state!.saveDriver(driver.selection.model); }
        catch { console.warn('Could not clear the saved voice handoff.'); }
      }
      return result;
    }
    finally {
      if (--this.pending === 0 && this.closed) this.closeStores();
    }
  }

  get connected() { return !!this.current?.connected; }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.opening?.close();
    this.current?.close();
    if (!this.pending) this.closeStores();
  }

  private closeStores() {
    this.watches?.close();
    this.state?.close();
  }
}
