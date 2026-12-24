-- A follow-up sent from the member's own mail (keeper-followup KX-3, design 3).
-- Bounded context: meetings
--
-- kx_drafts.state gains: sending, from when Send is pressed until the provider
-- answers; sent; and unknown, when it did not answer. Only a draft can begin to
-- be sent, so a second press finds nothing to send. Nothing is sent again by
-- itself: the member says what became of an unknown one.

ALTER TABLE kx_drafts ADD COLUMN sending_at TEXT;

ALTER TABLE kx_drafts ADD COLUMN sent_at TEXT;

ALTER TABLE kx_drafts ADD COLUMN sent_via TEXT;

ALTER TABLE kx_drafts ADD COLUMN sent_from TEXT;

-- column kx_drafts.sending_at: when Send was pressed. Sending for longer than any send takes is read as unknown.
-- column kx_drafts.sent_via: google or microsoft.
-- column kx_drafts.sent_from: the member's own address it was sent from.
