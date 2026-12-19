/**
 * GET /api/me  the caller's role ('admin' or 'viewer') and whether they signed
 * in as a person or with a service token. The email address is not returned.
 */
import { json, withAccess } from '../../../../packages/core/http.js';

export const onRequestGet = withAccess(async ({ access }) => json({ role: access.role, kind: access.kind }));
