-- Sentinel 0015: keyword list for SEO spam detection, one phrase per line.
-- Editable in the dashboard. The default holds common pharmacy, casino and
-- loan spam, and a Turkish list for illegal betting and gambling spam.

INSERT INTO settings (key, value) VALUES ('spam_keywords',
'online casino
casino bonus
slot gacor
situs judi
judi online
viagra
cialis
payday loan
replica watches
deneme bonusu
bonus veren siteler
casino siteleri
bahis siteleri
canlı bahis
kaçak bahis
yasadışı bahis
güvenilir bahis
bahis giriş
casino giriş
slot siteleri
freespin veren
escort bayan')
ON CONFLICT (key) DO NOTHING;

ALTER TABLE site_state ADD COLUMN spam_checked_at INTEGER;
