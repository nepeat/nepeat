import './styles.css';
import { render } from 'preact';
import { App } from './app.js';
import { reconnect, simulate } from './lab.js';

render(<App />, document.getElementById('app')!);
void (new URLSearchParams(location.search).has('simulate') ? simulate() : reconnect());
