-- Disposable D1 only. Refuse a second attempt even after a lost response.
CREATE UNIQUE INDEX credit_sandbox_once ON credit_topups ((1));
