CREATE OR REPLACE FUNCTION engine_julianday(at timestamp with time zone)
 RETURNS double precision
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE STRICT
RETURN (((((EXTRACT(epoch FROM at) * (1000)::numeric))::bigint + '210866760000000'::bigint))::double precision / (86400000)::double precision);
