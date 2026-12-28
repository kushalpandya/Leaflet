// SPDX-License-Identifier: AGPL-3.0-only
import { mount } from 'svelte';
import './app/theme.css';
import App from './App.svelte';
import { installTestHooks } from './app/testhooks';
import { isTouchApple } from './files/save';

installTestHooks();

// iOS Safari zooms the page when an input under 16 px takes focus; `maximum-scale=1` stops that (a user's own pinch
// still zooms). Elsewhere it would block page zoom (WCAG 1.4.4), so only Apple touch devices get it.
if (isTouchApple()) {
  const viewport = document.querySelector('meta[name="viewport"]');
  const content = viewport?.getAttribute('content');
  if (viewport && content && !content.includes('maximum-scale')) viewport.setAttribute('content', `${content}, maximum-scale=1`);
}

const target = document.getElementById('app');
if (!target) throw new Error('Missing #app element');

export default mount(App, { target });
