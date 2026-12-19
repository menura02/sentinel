-- Sentinel 0026: API checks. A site can send another method, headers, a body
-- and an Authorization header read from a secret (only the secret's name is
-- stored), expect specific status codes and assert values in a JSON response.

ALTER TABLE sites ADD COLUMN http_method TEXT NOT NULL DEFAULT 'GET'
  CHECK (http_method IN ('GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'));
ALTER TABLE sites ADD COLUMN request_headers TEXT;   -- JSON object of non-secret headers
ALTER TABLE sites ADD COLUMN request_body TEXT;
ALTER TABLE sites ADD COLUMN auth_secret TEXT
  CHECK (auth_secret IS NULL OR (auth_secret GLOB 'CHECK_[A-Z0-9_]*' AND auth_secret NOT GLOB '*[^A-Z0-9_]*'));
ALTER TABLE sites ADD COLUMN expected_status TEXT;   -- e.g. "200", "200-299,304" or "2xx"; NULL means below 400
ALTER TABLE sites ADD COLUMN json_assertions TEXT;   -- JSON array of { path, op, value }
