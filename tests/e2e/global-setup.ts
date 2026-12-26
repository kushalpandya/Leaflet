// SPDX-License-Identifier: AGPL-3.0-only
// Playwright globalSetup: generates the fixture PDFs the end-to-end tests open.
import { makeFixtures } from '../fixtures/make';

export default function globalSetup(): void {
  makeFixtures();
}
