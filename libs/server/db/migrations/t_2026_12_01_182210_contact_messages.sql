-- The messages visitors send through the website's contact page (docs/contact.md). `id` is made
-- when the page renders, so a form sent twice is one row. The nightly cleanup deletes a message
-- after 12 months. The checks match `libs/domain/contact-messages`.
CREATE TABLE contact_messages (
    id UUID PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    service TEXT NOT NULL,
    message TEXT NOT NULL,
    -- The page's language; NULL when the form posted none.
    language TEXT,
    created_at TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    CONSTRAINT contact_messages_name_check CHECK (char_length(name) BETWEEN 1 AND 100),
    CONSTRAINT contact_messages_email_check CHECK (char_length(email) BETWEEN 3 AND 320),
    CONSTRAINT contact_messages_service_check
        CHECK (service IN ('question', 'setup', 'managed', 'team-workflow')),
    CONSTRAINT contact_messages_message_check CHECK (char_length(message) BETWEEN 10 AND 5000)
);

CREATE INDEX contact_messages_by_age ON contact_messages (created_at);
