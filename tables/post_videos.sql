CREATE TABLE post_videos (
  id uuid NOT NULL,
  post_id uuid NOT NULL,
  kind smallint NOT NULL,
  file_key character varying(200) NOT NULL,
  content_type character varying(20) NOT NULL,
  size bigint NOT NULL,
  status smallint DEFAULT 1 NOT NULL,
  title character varying(100),
  description character varying(5000),
  chapters jsonb,
  captions_key character varying(200),
  thumbnail_key character varying(200),
  approved_at timestamp with time zone,
  approved_by_id integer,
  approved_by_name character varying(101),
  cut_version integer DEFAULT 1 NOT NULL,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  publish_at timestamp with time zone,
  review jsonb,
  thumbnail_candidates jsonb,
  changes_requested jsonb,
  CONSTRAINT post_videos_pkey PRIMARY KEY (id),
  CONSTRAINT post_videos_post_kind_key UNIQUE (post_id, kind),
  CONSTRAINT post_videos_approval_check CHECK (((status = 1) = (approved_at IS NULL))),
  CONSTRAINT post_videos_changes_requested_check CHECK (((changes_requested IS NULL) OR ((kind = 1) AND (status = 1)))),
  CONSTRAINT post_videos_content_type_check CHECK (((content_type)::text = ANY ((ARRAY['video/mp4'::character varying, 'video/webm'::character varying])::text[]))),
  CONSTRAINT post_videos_cut_version_check CHECK ((cut_version >= 1)),
  CONSTRAINT post_videos_kind_check CHECK ((kind = ANY (ARRAY[1, 2]))),
  CONSTRAINT post_videos_review_check CHECK (((review IS NULL) OR (kind = 1))),
  CONSTRAINT post_videos_size_check CHECK ((size > 0)),
  CONSTRAINT post_videos_status_check CHECK ((status = ANY (ARRAY[1, 2, 3]))),
  CONSTRAINT post_videos_thumbnail_candidates_check CHECK (((thumbnail_candidates IS NULL) OR (kind = 1)))
);

ALTER TABLE post_videos ADD CONSTRAINT post_videos_post_id_fkey FOREIGN KEY (post_id) REFERENCES blog_posts(id) ON DELETE CASCADE;

CREATE TRIGGER post_videos_queue_deletion AFTER DELETE OR UPDATE OF file_key, captions_key, thumbnail_key, thumbnail_candidates ON post_videos FOR EACH ROW EXECUTE FUNCTION queue_post_video_deletion();

-- Referenced by: post_video_sends CONSTRAINT post_video_sends_video_id_fkey FOREIGN KEY (video_id) REFERENCES post_videos(id) ON DELETE CASCADE
