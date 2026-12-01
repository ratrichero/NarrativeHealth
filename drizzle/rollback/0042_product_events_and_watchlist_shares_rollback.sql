-- Rollback for 0042. Manual use only: the app no longer reads either table,
-- but dropping them discards event history and issued share links.
DROP TABLE IF EXISTS watchlist_shares;
DROP TABLE IF EXISTS product_events;
