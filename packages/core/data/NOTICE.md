# Bundled data – sources and licences

## common-passwords.txt.gz

Deny list of common passwords for the offline password check (REQ-1.34, ASVS V6.2.4).

- Source: SecLists, file
  `Passwords/Common-Credentials/xato-net-10-million-passwords-1000000.txt`
  (<https://github.com/danielmiessler/SecLists>, last change of the file in commit
  `c205c36a445bff37f8e58a9ec829105cd4975c58`, 2025-05-08). Source file SHA-256:
  `424a3e03a17df0a2bc2b3ca749d81b04e79d59cb7aeec8876a5a3f308d0caf51`.
- Licence: SecLists is published under the MIT License, Copyright (c) 2018 Daniel Miessler. The
  underlying list goes back to Mark Burnett's "10 million passwords" data set (xato.net, 2015),
  which he released into the public domain.
- Processing: CR removed, entries with 12 to 256 characters kept (the minimum password length),
  lower-cased, duplicates dropped, the first 20,000 entries in the source's frequency order
  kept, one per line, compressed with `gzip -n -9`. Result SHA-256:
  `87e92898ec7625a017ebe833cd1340a2d713c4b71c1594773bed29b05982d0b1`.

Reproduce:

```sh
tr -d '\r' < xato-net-10-million-passwords-1000000.txt \
  | awk 'length($0)>=12 && length($0)<=256' \
  | awk '{l=tolower($0); if(!(l in s)){s[l]=1; print l}}' \
  | head -20000 | gzip -n -9 > common-passwords.txt.gz
```

MIT License text (SecLists):

```text
Copyright (c) 2018 Daniel Miessler

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
