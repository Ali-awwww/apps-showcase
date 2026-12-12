#!/usr/bin/env python3
"""Seed release_cache (D1) with current GitHub latest releases.

Fetches each app's latest release from GitHub locally (unauthenticated,
sequential) and writes seed-latest.sql next to this script: one
INSERT ... ON CONFLICT for key 'latest:releases:v2' with the same JSON
payload shape the Function stores. Apply AFTER migration 0011:
  wrangler d1 execute <db> --remote --file scripts/seed-latest.sql
fetchedAt is seed time: fresh for 10 minutes, then the Function
retries GitHub and stale-merges from this snapshot if the edge fetch
still fails, so the site recovers immediately after deploy.
"""
import json, time, urllib.request, urllib.error, os
APPS=[("phone-agent","وكيل الهاتف","أدوات",None,"phoneagent"),
("abu-jrin-market","سوق قرية أبو جرين","تسوق","https://ali-awwww.github.io/abu-jrin-market/",None),
("-Vibe-coding","فيب كودينغ","تطوير",None,None),
("-AW","AW","أدوات",None,None),
("crash-diagnoser","مشخّص الكراش","أدوات",None,None),
("family-games","تحدي العائلة","ألعاب",None,None),
("sadiq-al-muslim","صديق المسلم","أدوات",None,"sadiqalmuslim"),
("sibaq-al-maalumat","سباق المعلومات","ألعاب","https://ali-awwww.github.io/sibaq-al-maalumat/","sibaqalmaalumat")]
def pick(assets,suffix,arm=False):
    c=[a for a in assets if a.get("name","").lower().endswith(suffix) and a.get("browser_download_url")]
    if arm:
        for a in c:
            if "arm64-v8a" in a["name"].lower(): return a
        for a in c:
            if a["name"].lower()=="app-release.apk": return a
    return c[0] if c else None
items=[]
for repo,name,cat,web,scheme in APPS:
    item=dict(repo=repo,name=name,category=cat,hasRelease=False,tag=None,publishedAt=None,damascus=None,damascusDate=None,relative=None,apkUrl=None,apkName=None,apkSizeBytes=None,apkDownloadCount=None,apkSha256=None,downloadVerified=False,deltaUrl=None,deltaName=None,deltaSizeBytes=None,webUrl=web,androidScheme=scheme,htmlUrl=None,body=None,isNew=False,fetchError=False)
    try:
        req=urllib.request.Request(f"https://api.github.com/repos/Ali-awwww/{repo}/releases/latest",headers={"Accept":"application/vnd.github+json","User-Agent":"apps-showcase-seed"})
        raw=json.load(urllib.request.urlopen(req,timeout=30))
        apk=pick(raw.get("assets") or [],".apk",arm=True); delta=pick(raw.get("assets") or [],".delta")
        item.update(hasRelease=True,tag=raw["tag_name"],publishedAt=raw["published_at"],
          apkUrl=apk["browser_download_url"] if apk else None,apkName=apk["name"] if apk else None,
          apkSizeBytes=apk.get("size") if apk else None,apkDownloadCount=apk.get("download_count") if apk else None,
          deltaUrl=delta["browser_download_url"] if delta else None,deltaName=delta["name"] if delta else None,
          deltaSizeBytes=delta.get("size") if delta else None,htmlUrl=raw.get("html_url"),
          body=(raw.get("body") or "").strip() or None)
        print(repo,item["tag"])
    except urllib.error.HTTPError as e:
        if e.code!=404: item["fetchError"]=True
        print(repo,"HTTP",e.code)
    items.append(item); time.sleep(0.2)
now=int(time.time()*1000)
payload=json.dumps(dict(fetchedAt=now,items=items,githubAuthenticated=False,
  partialFailure=any(i["fetchError"] for i in items),retryAfterUntil=None),ensure_ascii=False)
sql=("INSERT INTO release_cache (cache_key, payload, updated_at) VALUES "
 f"('latest:releases:v2', '{payload.replace(chr(39),chr(39)*2)}', {now}) "
 "ON CONFLICT(cache_key) DO UPDATE SET payload=excluded.payload, updated_at=excluded.updated_at;\n")
out=os.path.join(os.path.dirname(os.path.abspath(__file__)),"seed-latest.sql")
open(out,"w").write(sql); print("wrote",out,len(sql),"bytes")
