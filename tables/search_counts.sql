CREATE TABLE search_counts (
  day date NOT NULL,
  query text NOT NULL,
  sessions integer DEFAULT 0 NOT NULL,
  empty integer DEFAULT 0 NOT NULL,
  picked integer DEFAULT 0 NOT NULL,
  picked_1 integer DEFAULT 0 NOT NULL,
  picked_2 integer DEFAULT 0 NOT NULL,
  picked_3 integer DEFAULT 0 NOT NULL,
  picked_4_plus integer DEFAULT 0 NOT NULL,
  CONSTRAINT search_counts_pkey PRIMARY KEY (day, query),
  CONSTRAINT search_counts_query_check CHECK (((char_length(query) >= 1) AND (char_length(query) <= 64)))
);
