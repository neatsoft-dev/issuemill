CREATE TABLE post_video_uploads (
  post_id uuid NOT NULL,
  kind smallint NOT NULL,
  upload_id character varying(1024) NOT NULL,
  object_key character varying(200) NOT NULL,
  content_type character varying(20) NOT NULL,
  size bigint NOT NULL,
  part_size integer NOT NULL,
  token_id uuid NOT NULL,
  started_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT post_video_uploads_pkey PRIMARY KEY (post_id, kind),
  CONSTRAINT post_video_uploads_content_type_check CHECK (((content_type)::text = ANY ((ARRAY['video/mp4'::character varying, 'video/webm'::character varying])::text[]))),
  CONSTRAINT post_video_uploads_kind_check CHECK ((kind = ANY (ARRAY[1, 2]))),
  CONSTRAINT post_video_uploads_part_size_check CHECK ((part_size >= 5242880)),
  CONSTRAINT post_video_uploads_size_check CHECK ((size > 0))
);

ALTER TABLE post_video_uploads ADD CONSTRAINT post_video_uploads_post_id_fkey FOREIGN KEY (post_id) REFERENCES blog_posts(id) ON DELETE CASCADE;
