// SPDX-License-Identifier: AGPL-3.0-only
import { mount } from 'svelte';
import './app/theme.css';
import App from './App.svelte';

const target = document.getElementById('app');
if (!target) throw new Error('Missing #app element');

export default mount(App, { target });
