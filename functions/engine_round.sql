CREATE OR REPLACE FUNCTION engine_round(x double precision, digits integer DEFAULT 0)
 RETURNS double precision
 LANGUAGE plpgsql
 IMMUTABLE PARALLEL SAFE STRICT
AS $function$
DECLARE
  bits INT8 := ('x' || encode(float8send(abs(x)), 'hex'))::BIT(64)::INT8;
  biased INT4 := (bits >> 52)::INT4;
  mantissa NUMERIC := (bits & 4503599627370495)
    + CASE WHEN biased > 0 THEN 4503599627370496 ELSE 0 END;
  shift INT4 := 1075 - greatest(biased, 1);
BEGIN
  -- Already whole, or not finite: SQLite returns it as it is.
  IF abs(x) > 4503599627370496 OR biased = 2047 THEN RETURN x; END IF;
  IF digits <= 0 THEN RETURN sign(x) * trunc(abs(x) + 0.5::FLOAT8); END IF;
  IF shift <= 0 THEN RETURN x; END IF;
  -- abs(x) is mantissa / 2^shift exactly: round abs(x) * 10^digits half up, in whole numbers.
  RETURN sign(x) * (div(mantissa * 10::NUMERIC ^ digits * 2 + 2::NUMERIC ^ shift,
    2::NUMERIC ^ (shift + 1)) / 10::NUMERIC ^ digits)::FLOAT8;
END $function$;
