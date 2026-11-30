import json, urllib.request, time, sys

SAMPLE = """2026학년도 2학기 현장체험학습 안내

안녕하세요. 학부모님. 12월 11일(금) 실시하는 현장체험학습(경주)과 관련하여 안내드립니다.
- 일시: 12월 11일(금) 08:30 교실 집결, 17:30 학교 도착 예정
- 참가비: 1인 25,000원 (12월 5일(금)까지 담임선생님께 현금 또는 계좌이체)
- 제출: 참가동의서 + 개인정보동의서 (12월 4일(목)까지)
- 준비물: 도시락, 물, 필기도구, 멀미약(필요시)
- 미제출 시 참가가 어렵습니다. 문의: 2학년부 054-000-0000"""

SYS = """너는 한국의 학교·학원 공지문에서 학생과 학부모가 실제로 챙겨야 할 것만 구조화해 뽑는 추출기다.
규칙:
1. 원문에 없는 내용을 만들지 않는다.
2. 모든 항목에 원문 근거 문장을 그대로(한 글자도 바꾸지 않고) evidence에 넣는다.
3. date_text에는 원문 날짜 표현을 그대로, 해석한 날짜는 date에 YYYY-MM-DD로 넣는다. 연도가 없으면 기준일 다음에 오는 가장 가까운 날로 본다. 확실하지 않으면 date는 null.
4. 마감이 있는 것(제출·납부·신청)은 deadline을 YYYY-MM-DD로 넣는다.
5. 출력은 아래 스키마의 JSON 하나만. 설명·인사말·코드펜스 금지.

스키마:
{"summary":"한 줄 요약","items":[{"title":"챙길 일(20자 이내)","kind":"제출|일정|준비물|비용|안내","date":"YYYY-MM-DD|null","date_text":"원문 날짜 표현|null","time":"HH:MM|null","deadline":"YYYY-MM-DD|null","where":"제출처·장소|null","amount":"금액|null","evidence":"원문 문장"}],"needs_check":["애매해서 사람이 확인해야 할 점"]}"""

def call(model, sys_, user):
    body = json.dumps({
        "model": model,
        "messages":[{"role":"system","content":sys_},{"role":"user","content":user}],
        "temperature":0.2,
        "response_format":{"type":"json_object"},
    }).encode()
    req = urllib.request.Request("https://text.pollinations.ai/openai", data=body, headers={"Content-Type":"application/json"})
    t=time.time()
    with urllib.request.urlopen(req, timeout=90) as r:
        d = json.loads(r.read().decode())
    return d["choices"][0]["message"]["content"], round(time.time()-t,1), d.get("model")

user = f"기준일: 2026-12-01 (화)\n\n[공지 원문]\n{SAMPLE}"
for m in sys.argv[1:]:
    try:
        out, sec, real = call(m, SYS, user)
        print("=== model:", m, "->", real, f"{sec}s")
        print(out[:1500])
        print()
    except Exception as e:
        print("=== model:", m, "ERROR", e)
    time.sleep(3)
