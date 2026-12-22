/** GET /status/assets/<file>  the files this page shares with the dashboard, see packages/core/shared-assets.js. */
import { serveSharedAsset } from '../../../../../packages/core/shared-assets.js';

export const onRequestGet = (/** @type {any} */ context) => serveSharedAsset(context);
