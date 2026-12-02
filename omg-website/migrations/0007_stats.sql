-- Visitor counts for the admin page's Stats tab (src/stats.js). Only totals per
-- day are kept: no IP address, cookie, user agent or anything else about a
-- visitor.
--   visit  / all                    pages opened from outside the site (or with no referrer)
--   page   / home, makeup, ...      every page opened, by page
--   source / google, instagram, ... where each visit came from
--   device / phone, tablet, computer
--   step   / calendar, time, request  how far visitors got with booking
CREATE TABLE stats (
  day   TEXT    NOT NULL CHECK (length(day) = 10),
  kind  TEXT    NOT NULL CHECK (kind IN ('visit', 'page', 'source', 'device', 'step')),
  key   TEXT    NOT NULL CHECK (length(key) BETWEEN 1 AND 20),
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, kind, key)
);

-- When OMG asked the client for a Google review from the admin page (the
-- "Ask for a review" button on a finished booking), so it isn't asked twice.
ALTER TABLE booking_requests ADD COLUMN review_asked_at INTEGER;
