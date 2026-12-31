ALTER TABLE support_tickets ADD COLUMN request_channel TEXT
  CHECK (request_channel IN ('email', 'sms'));

UPDATE support_tickets
   SET request_channel = claims.channel
  FROM support_chatwoot_claims AS claims
 WHERE support_tickets.id = claims.claimed_ticket_id
   AND support_tickets.source = 'console';
