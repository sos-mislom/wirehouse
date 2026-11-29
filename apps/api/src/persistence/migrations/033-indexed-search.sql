CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE FUNCTION warehouse.search_key(text) RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
AS $$ SELECT replace(lower(translate($1,'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ','абвгдеёжзийклмнопрстуфхцчшщъыьэюя')),'ё','е') $$;
-- pg_trgm under the C locale classifies Cyrillic as non-word characters. The
-- lossless ASCII byte key provides a portable candidate index; each query also
-- checks strpos() on the folded original to reject false byte-boundary hits.
CREATE FUNCTION warehouse.search_hex(text) RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
AS $$ SELECT encode(convert_to(warehouse.search_key($1),'UTF8'),'hex') $$;
CREATE INDEX tickets_search_trgm ON warehouse.tickets USING gin((warehouse.search_hex(COALESCE(number,'')||' '||COALESCE(title,'')||' '||COALESCE(description,'')||' '||COALESCE(category,''))) gin_trgm_ops);
CREATE INDEX tickets_search_prefix ON warehouse.tickets USING gin(to_tsvector('simple'::regconfig,warehouse.search_key(COALESCE(number,'')||' '||COALESCE(title,'')||' '||COALESCE(description,'')||' '||COALESCE(category,''))));
CREATE INDEX tenants_search_trgm ON warehouse.tenants USING gin((warehouse.search_hex(COALESCE(name,'')||' '||COALESCE(inn,'')||' '||COALESCE(contact_name,'')||' '||COALESCE(phone,'')||' '||COALESCE(email,''))) gin_trgm_ops);
CREATE INDEX tenants_search_prefix ON warehouse.tenants USING gin(to_tsvector('simple'::regconfig,warehouse.search_key(COALESCE(name,'')||' '||COALESCE(inn,'')||' '||COALESCE(contact_name,'')||' '||COALESCE(phone,'')||' '||COALESCE(email,''))));
-- Ticket search may match a visible party name, never their private contacts.
CREATE INDEX tenants_name_search_trgm ON warehouse.tenants USING gin((warehouse.search_hex(COALESCE(name,''))) gin_trgm_ops);
CREATE INDEX tenants_name_search_prefix ON warehouse.tenants USING gin(to_tsvector('simple'::regconfig,warehouse.search_key(COALESCE(name,''))));
CREATE INDEX properties_search_trgm ON warehouse.properties USING gin((warehouse.search_hex(COALESCE(name,'')||' '||COALESCE(address,'')||' '||COALESCE(description,''))) gin_trgm_ops);
CREATE INDEX properties_search_prefix ON warehouse.properties USING gin(to_tsvector('simple'::regconfig,warehouse.search_key(COALESCE(name,'')||' '||COALESCE(address,'')||' '||COALESCE(description,''))));
CREATE INDEX units_search_trgm ON warehouse.units USING gin((warehouse.search_hex(COALESCE(number,'')||' '||COALESCE(building,'')||' '||COALESCE(entrance,''))) gin_trgm_ops);
CREATE INDEX units_search_prefix ON warehouse.units USING gin(to_tsvector('simple'::regconfig,warehouse.search_key(COALESCE(number,'')||' '||COALESCE(building,'')||' '||COALESCE(entrance,''))));
CREATE INDEX users_name_search_trgm ON warehouse.users USING gin((warehouse.search_hex(COALESCE(full_name,''))) gin_trgm_ops);
CREATE INDEX users_name_search_prefix ON warehouse.users USING gin(to_tsvector('simple'::regconfig,warehouse.search_key(COALESCE(full_name,''))));
