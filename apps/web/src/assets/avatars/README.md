# Account avatars

Artwork: **Open Peeps by Pablo Stanley**, remixed through DiceBear 9.x and
vendored as static SVG. The clothing palette is adapted to the application's
graphite and route colors. Asset URLs, hashes and changes are in `sources.json`.

- Original artwork: https://www.openpeeps.com/
- Style and creator credit: https://www.dicebear.com/styles/open-peeps/
- License: **CC0 1.0 Universal**, https://creativecommons.org/publicdomain/zero/1.0/

These assets are bundled with the website and the Android application. Rendering
never sends names, account IDs or profile data to an avatar service.

`RoleAvatar` defaults to `neutral`. Its optional `gender` parameter is for an
explicit profile value only; the application does not infer it from a name or
role. Existing accounts have no gender field and therefore use the neutral set.
