-- Run once on the API gateway database. Credentials are supplied separately.
CREATE TABLE IF NOT EXISTS smr_feed_credentials (
    client_code VARCHAR(80) PRIMARY KEY,
    access_key VARBINARY(512) NOT NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS smr_compliance (
    scope VARCHAR(12) NOT NULL,
    owner_id BIGINT UNSIGNED NOT NULL,
    item VARCHAR(24) NOT NULL,
    status VARCHAR(20) NOT NULL,
    verified_on DATE NULL,
    expires_on DATE NULL,
    review_on DATE NULL,
    required_by_client TINYINT(1) NOT NULL DEFAULT 0,
    document MEDIUMBLOB NULL,
    mime VARCHAR(32) NULL,
    revision INT UNSIGNED NOT NULL DEFAULT 1,
    updated_by BIGINT UNSIGNED NOT NULL,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (scope, owner_id, item)
) ENGINE=InnoDB;
