import sys,hashlib
mid,ctx,desc=sys.argv[1:4]
h=hashlib.sha256(open(f'packages/db/src/migrations/{mid}/up.sql','rb').read()).hexdigest()
p='packages/db/src/manifest.ts'; s=open(p).read()
if f'id: "{mid}"' in s:
    import re
    s=re.sub(r'(id: "%s".*?checksum:\s*")[0-9a-f]{64}'%mid,lambda m:m.group(1)+h,s,flags=re.S)
else:
    s=s.rstrip(); assert s.endswith('  ],\n};')
    s=s[:-len('  ],\n};')]+f'''    {{
      id: "{mid}",
      context: "{ctx}",
      path: "{mid}/up.sql",
      checksum:
        "{h}",
      description:
        "{desc}",
    }},
  ],
}};
'''
open(p,'w').write(s)
