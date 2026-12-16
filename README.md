# 이유 가계부: 저장소 API, 파서, 입력 화면(PWA)

결제 직후 온 문자나 메일을 아이폰 단축어가 원문 그대로 보내면 서버가 파싱해서 기록을 만든다.
저장소는 구글 시트 「이유 가계부 DB」이고 서버는 그 시트에 묶인 Apps Script 웹 앱이다.
상세 요구사항은 `요구사항-1단계.md`에 있다.

## 폴더 구조

| 위치 | 내용 |
|---|---|
| `apps-script/` | Apps Script에 올릴 파일. `00`~`50`은 순수 로직이라 Node 테스트도 같은 파일을 쓴다 |
| `apps-script/90_gas_main.js` | Apps Script 전용: 시트 저장소, `doPost`와 `doGet`, 설치 함수 |
| `test/` | Node 자동 테스트 (`node:test`, 외부 패키지 없음) |
| `fixtures/` | 가짜 값으로 바꾼 문자와 메일 예시 |
| `pwa/` | 2단계 아이폰 입력 화면. 정적 파일이라 그대로 올리면 된다 (아래 「입력 화면」) |
| `tools/screenshots.cjs` | 가짜 데이터로 화면을 띄워 스크린샷을 찍고 저장 흐름을 확인한다 |
| `스크린샷/` | 위 도구가 만든 아이폰 크기 화면 |
| `디자인-미리보기.html` | 화면 디자인과 결제 뒤 흐름을 한 파일로 보는 미리보기 (가짜 데이터, 외부 요청 없음) |
| `.github/workflows/pages.yml` | GitHub Pages에 `pwa/`만 올리는 설정 |

## 테스트

Node 20 이상에서 실행한다. 설치할 패키지는 없다.

```
npm test
```

## 배포 절차 (사용자가 직접 한다)

**폰만으로 올리기:** `https://rgtuu.github.io/iyu-gagyebu/setup/`을 아이폰 사파리로 열면 순서와 복사 버튼이 있다. `apps-script/`를 한 파일로 합친 `pwa/setup/Code.gs.txt`와 `appsscript.json.txt`를 복사해 script.google.com의 새 프로젝트에 붙여 넣고 `setupAll`을 한 번 실행한다. 시트에 묶이지 않은 스크립트라 `setupAll`이 「이유 가계부 DB」 시트를 새로 만든다. `apps-script/`를 고치면 `node tools/build-gas.cjs`로 한 파일을 다시 만든다 (테스트가 최신인지 확인한다).

**쿠팡 주문 메일 (사용자 결정 2026-12-14):** 단축어 대신 서버가 10분마다 지메일에서 `from:noreply@e.coupang.com` 메일을 직접 읽어 ingest와 같은 길로 기록한다 (`pollCoupangMail`, 트리거는 `setupAll`이 건다). 권한을 읽기 전용(`gmail.readonly`)으로 좁히려고 GmailApp 대신 고급 서비스 Gmail API를 쓰며 `appsscript.json`에 켜 두었다. HTML 메일은 `htmlToText_`(`35_mail_text.js`)가 칸마다 한 줄로 푼다.

아래는 시트에 묶인 스크립트로 PC에서 올리는 원래 절차다.

1. **시트 만들기.** 구글 드라이브에서 새 스프레드시트를 만들고 이름을 「이유 가계부 DB」로 바꾼다.
2. **스크립트 열기.** 시트 메뉴의 확장 프로그램 > Apps Script를 누른다. 시트에 묶인 스크립트가 열린다.
3. **코드 넣기.** 둘 중 하나를 고른다.
   - **붙여넣기:** `apps-script` 폴더의 `.js` 파일마다 편집기에서 같은 이름의 스크립트 파일을 만들고 내용을 붙여 넣는다. 기본으로 있던 `Code.gs`는 지운다. 프로젝트 설정(톱니바퀴)에서 「편집기에서 appsscript.json 매니페스트 파일 표시」를 켜고 `appsscript.json` 내용도 덮어쓴다.
   - **clasp:** `npm install -g @google/clasp` 후 `clasp login`을 한다. 프로젝트 설정에서 스크립트 ID를 복사해 `.clasp.json.example`을 `.clasp.json`으로 복사하고 ID를 넣는다. 그다음 이 폴더에서 `clasp push`를 실행한다. `.clasp.json`은 git에 올리지 않는다.
4. **시트 준비.** 편집기 위쪽 함수 목록에서 `setupSheets`를 골라 실행한다. 처음 실행할 때 권한 승인 창이 뜬다. 탭 네 개(transactions, categories, raw_signals, settings)와 머리글이 생긴다. 카테고리는 처음 요청 때 서버가 8개(식비, 카페, 담배, 편의점, 쇼핑, 생활, 구독, 기타)를 넣고, 예전 11개가 있으면 지우지 않고 숨긴다. settings 탭과 reports 탭은 처음 저장할 때 서버가 스스로 만든다.
5. **토큰 만들기.** `initTokens`를 실행한다. 프로젝트 설정 > 스크립트 속성에 `WRITE_TOKEN`과 `READ_TOKEN`이 생긴다. 값은 그 화면에서만 확인하고 코드나 채팅에 붙여 넣지 않는다.
6. **청소 트리거.** `installDailyPurgeTrigger`를 실행한다. 매일 새벽 4시에 7일 지난 원문 사본을 지운다.
7. **웹 앱 배포.** 배포 > 새 배포 > 유형 「웹 앱」을 고른다. 실행 주체는 「나」, 액세스 권한은 「모든 사용자」로 둔다. 배포하면 나오는 웹 앱 URL을 단축어에 넣는다.
8. **확인.** 아래 「동작 확인」 명령으로 categories를 불러 본다.

코드를 고친 뒤에는 배포 > 배포 관리에서 같은 배포를 「새 버전」으로 수정해야 URL이 바뀌지 않는다.

## API

모든 요청은 웹 앱 URL 하나로 간다. 응답은 언제나 JSON이고 실패하면 `{"ok": false, "error": "코드"}`다.

**POST**: `Content-Type: text/plain`, 본문은 JSON `{"token": ..., "action": ..., ...}`. text/plain이라 브라우저의 CORS 사전 요청이 생기지 않는다.

| action | 토큰 | 본문 | 하는 일 |
|---|---|---|---|
| ingest | 쓰기 | `source_hint`(hana_bank 또는 coupang_email, 생략하면 자동 판별), `raw_text`, `received_at`(ISO 8601, 시간대 필수), 쿠팡은 `from`과 `subject`도 가능 | 원문을 파싱해 기록을 만든다. 응답 `{id, amount, parsed_ok, status, amount_check?, skip?, topup_candidate?, memo?, duplicate?, ignored?}` |
| create | 쓰기 | `amount`(정수), `kind`, `merchant`, `reason`, `memo`, `category_id`, `occurred_at`, `client_id`(오프라인 재전송 중복 방지) | 직접 입력 |
| update | 쓰기 | `id`와 고칠 칸(`reason`, `memo`, `category_id`, `amount`, `merchant`, `occurred_at`, `kind`), `remember_merchant`(true면 이 가게의 다음 기록도 같은 카테고리) | 금액을 고쳐도 `amount_parsed`는 그대로. 이유가 있으면 DONE. 입금에 `category_id: "정산"`이면 사용자 정산. `kind: "TRANSFER"`는 내 계좌 이동이라 합계에서 빠지고, 원래 종류로 되돌릴 수 있다 |
| delete | 쓰기 | `id` | 소프트 삭제 (`deleted=true`) |
| list | 쓰기 또는 읽기 | | `{recent: 최근 30건, pending: 이유 미입력, failed: 파싱 실패, summary: {today, week, month}, hints: {reasons, category_by_merchant, top_category}, quick: 빠른 버튼 목록 또는 null}`. hints는 지금 화면에서 쓰지 않는다. 합계는 한국 시각 기준이고 주는 월요일에 시작하며 충전, 입금, 내 계좌 이동은 빼고 환불은 음수로 상계한다. 사용자가 누른 정산은 세 합계 모두에서, Claude가 보고에서 찾은 정산은 이번 달에서만 뺀다 (0 아래로는 내려가지 않음). `features: ["report", "settle", "transfer"]`로 새 서버임을 알린다 |
| get | 쓰기 또는 읽기 | `id` | 기록 한 건 (지운 기록도 `deleted: true`로) |
| categories | 쓰기 또는 읽기 | | 카테고리 목록 |
| quick_get | 쓰기 또는 읽기 | | 빠른 버튼 목록 `{quick: [{mode, icon, reason}] 또는 null}` (settings 탭 key=quick) |
| quick_set | 쓰기 | `quick`(목록, 12개까지, 이유 20자까지, 이유 중복 없음), `if_empty`(true면 저장된 목록이 없을 때만) | 목록을 통째로 바꾼다. 응답 `{quick: 서버에 있는 목록, applied}` |
| report_data | 보고 | `week`(월요일 YYYY-MM-DD, 생략하면 이번 주) | `{week, week_end, now, categories, merchant_categories, totals, previous, previous_report, tobacco_price, check_list, transactions}`. tobacco_price는 담배 섞인 결제에서 담배로 뗄 한 갑 값(서버가 나눠 세므로 카테고리는 하나만 정하면 된다). check_list는 앱이 보이는 확인 목록. transactions는 그 주와 앞 7일 기록이고 각각 `in_week`, `user_settled`가 붙는다 |
| report_categorize | 보고 | `items: [{id, category_id}]` (1~300개) | 카테고리가 빈 결제와 환불에만 한 번에 쓴다. 기억한 가게는 그 카테고리가 이긴다. 서버 규칙이 넣고 아무도 안 고친 카테고리는 바꿀 수 있고, 규칙과 다르면 그 가게를 기억한다. 응답 `{applied, results: [{id, result: set, replaced_rule, already_set, not_found, not_spending, bad_category, duplicate}], learned: [{merchant, category_id}]}` |
| report_save | 보고 | `week`, `text`(4000자까지), `check_items`(30개, 각 300자까지), `settlements: [{deposit_id, category_id?}]`(그 주 입금만), `source`(pc 또는 cloud, 기본 cloud) | 숫자는 서버가 다시 계산해 reports 탭에 주마다 한 줄로 쓴다. 같은 주는 덮어쓰고 지난주 숫자도 다시 계산한다. 출처 순위는 rule < cloud < pc이고 낮은 출처가 높은 출처를 덮으려 하면 `better_report_exists`. 응답 `{report, previous_refreshed, replaced?}` |
| report_get | 쓰기, 읽기, 보고 | `weeks`(1~12, 기본 5), `week` | `{categories, weeks: [{week, week_end, total, spend, settled, income, has_report}], detail: {고른 주의 합계, by_category, report, transactions, check_list}}`. 담배 섞인 결제는 by_category에서 담배와 나머지로 나뉘고, 그 기록에 `split: [{cat, amount}]`가 붙는다. check_list: `[{id, occurred_at, amount, merchant, why}]`, why는 `reason`(이유 없음), `tobacco`(담뱃값보다 적음), `transfer`(받는 사람이 내 이름이 아닌 내 계좌 이동) |
| report_settings_set | 쓰기 | `tobacco_price`(1~100000), `owner_name`(40자까지, 빈 글자는 지움) | 보고 설정을 settings 탭에 쓴다. 응답 `{report_settings}`. list 응답에도 `report_settings`가 온다 |
| report_rule | 보고 | `week`, `preview`(true면 계산만) | 서버 규칙 보고. 그 주 보고가 없을 때만 빈 카테고리를 가게 기억, 구독 목록, 낱말 규칙으로 채우고 숫자 보고를 쓴다(`source: rule`). 일요일 21:20부터와 월요일에는 10분 쿠팡 메일 트리거가 같은 일을 한다. `preview`는 보고가 있어도 계산 결과만 돌려준다 |
| report_token | 쓰기 | `rotate`(true면 새로 만듦) | 보고 토큰 값을 돌려준다. 없으면 만든다. 응답 `{token, created}` |

**GET**: 읽기 토큰만 받는다. 쓰기 토큰을 주소에 넣으면 거절한다.

- `?token=읽기토큰&since=ISO시각&since_id=ID`: `updated_at`이 바뀐 기록을 최대 200건 돌려준다. 지운 기록도 `deleted: true`로 온다. 응답의 `next_since`와 `next_since_id`를 다음 요청에 넘기면 빠짐없이 이어진다.
- `?token=읽기토큰&what=categories`: 카테고리 목록.

**오류 코드:** `unauthorized`(토큰 없음이나 틀림), `forbidden`(권한 없는 토큰), `locked`(틀린 토큰 1분 10회 초과로 10분 잠김), `not_configured`(스크립트 속성에 토큰 없음), `busy`(잠금 대기 10초 초과), `bad_json`, `bad_request`, `unknown_action`, `bad_raw_text`, `bad_received_at`, `unknown_source_hint`, `bad_amount`, `bad_kind`, `bad_reason`, `bad_memo`, `bad_merchant`, `bad_category`, `bad_occurred_at`, `bad_client_id`, `bad_since`, `bad_quick`, `bad_week`, `bad_weeks`, `bad_items`, `bad_text`, `bad_check_items`, `bad_settlements`, `bad_source`, `bad_tobacco_price`, `bad_owner_name`, `better_report_exists`, `not_found`, `internal`.

### 동작 확인 (PowerShell)

Apps Script 웹 앱은 응답 전에 한 번 다른 주소로 넘겨주므로 `-L`이 필요하다.

```
curl.exe -L "웹앱URL?token=읽기토큰&what=categories"
curl.exe -L -H "Content-Type: text/plain" --data "{\"token\":\"쓰기토큰\",\"action\":\"list\"}" "웹앱URL"
```

## 입력 화면 (pwa/)

**원칙:** 입력할 때 절대 귀찮게 하지 않는다. 목적은 「이거 어디서 쓴 거지?」만 없게 하는 것이다. 그래서 화면은 이유 칸 하나만 묻고 카테고리는 묻지 않는다. 카테고리는 Claude가 일주일마다 기록을 보고 묶어서 보고할 때 채운다 (서버의 `category_id`는 비워 둬도 되고 이유만 있으면 DONE).

프레임워크 없는 정적 사이트다. 첫 로드 JS는 약 35KB다. 화면 주소는 해시로 나눈다.

| 주소 | 화면 |
|---|---|
| `#/` | 홈: 오늘, 이번 주, 이번 달 합계와 「이유 비어 있음 N건」 카드, 파싱 실패 건(빨간색, 맨 위), 최근 30건, 아래 고정 [+ 직접 입력] |
| `#/r/<id>` | 기록 입력과 수정: 금액(누르면 고침), 출처와 가맹점과 시각, 이유 칸 하나(포커스, 안내 문구 없음), 빠른 버튼(기본 「담배」 「커피」, 누르면 그 말로 바로 저장, 설정에서 고침), [저장], [삭제]. 쿠팡처럼 메모가 있으면 보여만 준다 |
| `#/r/<id>?chain=1` | 미입력 건을 오래된 순으로 이어서 연다 (홈의 카드가 쓰는 주소). 오른쪽 위 「다음」으로 건너뛴다 |
| `#/new` | 직접 입력 (현금 등): 금액과 이유 칸 하나와 빠른 버튼. 금액에 포커스, 시각은 저장한 때, 출처는 MANUAL |
| `#/settings` | 저장소 주소와 쓰기 토큰 저장, 연결 점검, 빠른 버튼 고치기(추가, 그림 또는 글자, 이유, 삭제는 한 번 묻고, ≡ 끌어서 순서. 목록은 시트에 저장해 홈 화면 앱과 단축어 화면이 같음), 전송 대기 건수 |

**단축어가 여는 주소:** 문자 원문은 주소에 싣지 않는다 (Safari 방문 기록에 남기 때문). 단축어가 ingest를 보낸 뒤 응답의 `id`로 `https://<PWA 주소>/#/r/<id>`를 연다. 응답에 `skip`이 있거나(충전, 쿠팡 주문) `ignored`이면 열지 않는다. 쿠팡 주문은 메모에 상품명이 있어 이유를 묻지 않고 바로 DONE이다 (사용자 결정 2026-12-14). 카카오페이 10,000원 건은 같은 주소로 열면 화면이 금액 칸을 먼저 연다.

**저장 방식:** [저장]을 누르면 작업을 기기의 IndexedDB 큐에 먼저 넣고 0.5초 확인 표시 뒤 바로 넘어간다. 큐는 뒤에서 보내며 연결이 돌아올 때, 앱을 다시 열 때, 30초마다 다시 보낸다. 네트워크 오류나 `busy`, `locked`, `unauthorized` 같은 오류면 큐에 남기고, `not_found`나 `bad_*`처럼 다시 보내도 안 될 작업은 버리고 알린다. 직접 입력은 `client_id`를 붙여 여러 번 보내도 한 건만 생긴다.

**기기에 두는 것:** 저장소 주소, 쓰기 토큰(localStorage), 카테고리 캐시, 전송 대기 큐뿐이다. 기록 목록은 메모리에만 두고 원본은 언제나 서버다. 토큰은 POST 본문에만 넣는다. 화면의 글자는 모두 textContent로 넣어 HTML로 해석하지 않는다.

**Safari와 홈 화면 앱:** 둘은 저장 공간이 따로라서 토큰은 홈 화면 앱에 넣는다. 단축어는 서버에 보내기만 하고 앱을 열지 않는다 (이유는 푸시 알림을 눌러 적는다).

**올리기: GitHub Pages (사용자가 직접 한다)**

1. GitHub에서 새 저장소를 만든다. 무료 요금제의 GitHub Pages는 **공개 저장소**에서만 된다. 이 폴더에는 토큰이나 실제 문자가 없고(토큰은 스크립트 속성, 예시는 가짜 값) 공개되어도 되는 것만 있다.
2. 이 폴더를 그 저장소의 `main` 브랜치로 올린다.
3. 저장소의 Settings > Pages > Build and deployment > Source를 「GitHub Actions」로 바꾼다.
4. `.github/workflows/pages.yml`이 테스트를 돌리고 통과하면 `pwa/` 폴더만 올린다. Actions 탭에서 끝나면 `https://<아이디>.github.io/<저장소 이름>/`로 열린다.
5. 이 주소가 단축어가 여는 PWA 주소다 (`https://<아이디>.github.io/<저장소 이름>/#/r/<id>`).

파일 경로는 모두 상대 경로라서 저장소 이름이 주소에 들어가도 그대로 동작한다. 파일을 고치면 `sw.js`의 `VERSION`을 올린다. `index.html`의 CSP는 Apps Script 주소(script.google.com, script.googleusercontent.com)로만 연결을 허용한다.

**스크린샷과 화면 동작 확인:** `playwright-core`와 크롬이 있으면 `PW_CORE=<playwright-core 경로> node tools/screenshots.cjs`로 `스크린샷/`에 화면을 찍는다. 저장소 API는 진짜 apps-script 코드를 메모리 저장소로 돌리므로 인터넷에 아무것도 보내지 않는다. 카카오페이 금액 수정 저장, 직접 입력 저장, 오프라인 저장 뒤 재전송, 악성 글자 표시를 함께 확인한다.

### 아이폰 확인 목록 (올린 뒤)

1. Safari로 PWA 주소를 열고 설정에서 웹 앱 URL과 쓰기 토큰을 넣고 [연결 점검]을 누른다.
2. 공유 > 홈 화면에 추가 후 홈 화면 앱에서도 1을 한 번 더 한다.
3. 단축어로 문자 하나를 보내 `#/r/<id>`가 2초 안에 금액을 보여주는지 본다.
4. 이유 칸에 키보드가 바로 올라오는지 본다. 안 올라오면 칸을 한 번 탭한다 (iOS 제한).
5. 카카오페이 10,000원 건에서 금액 칸이 선택된 채 숫자 키패드가 뜨는지 본다.
6. 비행기 모드에서 저장하고 홈에 「전송 대기 1건」이 보이는지, 비행기 모드를 끄면 사라지는지 본다.

## 파서 요약

**하나은행 문자** (`hana_bank@1`): [Web발신]을 포함해 정확히 다섯 줄. 「하나,」 줄이 없으면 기록하지 않는다. 계좌번호 줄과 이름은 어디에도 남기지 않는다. 「잔액」으로 시작하는 줄은 버린다. 5번째 줄이 「카카오페이」면 KAKAOPAY이고 10,000원이면 `amount_check`. 출금 5번째 줄에 쿠팡이나 쿠페이가 있으면 쿠페이 충전으로 보고 `skip`(10,000원 단위가 아니면 일반 기록과 `topup_candidate`).

**쿠팡 주문 확인 메일** (`coupang_email@1`): 보낸 사람 noreply@e.coupang.com, 제목이 [쿠팡]으로 시작하고 「주문하신 내역」 포함. 받으시는 분 부분은 맨 먼저 잘라 낸다. 금액은 총 결제금액. 결제수단 줄에 쿠페이 머니가 있으면 `COUPAY_MONEY`. 주문번호가 있으면 중복 방지 키로 쓴다. memo 열에는 「첫 상품명 외 N건 / 결제: 결제수단」을 자동으로 넣는다.

**상태:** 이유가 있으면 DONE. 쿠페이 충전(TOPUP)과 하나은행 입금(DEPOSIT)은 소비가 아니라서 이유 없이 DONE. 나머지는 PENDING_REASON이고 파싱에 실패하면 PARSE_FAILED.

**공통:** 원문 사본(`raw_masked`)에는 금액이 아닌 4자리 이상 숫자를 ***로 가려서 7일만 둔다. 같은 원문은 몇 번 와도 기록이 하나다.

## 토큰 교체

1. 프로젝트 설정 > 스크립트 속성에서 `WRITE_TOKEN`이나 `READ_TOKEN`을 지운다.
2. `initTokens`를 다시 실행해 새 값을 만든다 (32바이트 무작위, 16진수 64자).
3. 단축어와 앱에 새 토큰을 넣는다. 재배포는 필요 없다.

**보고 토큰** (`REPORT_TOKEN`)은 주간 보고를 쓰는 Claude 예약 작업 전용이다. 기록을 읽고, 빈 카테고리를 채우고, reports 탭에 쓰는 것만 할 수 있고 지우기와 다른 고치기는 못 한다. 앱 설정 > 보고 토큰 > 「복사」를 누르면 서버가 없을 때 만들고 값을 클립보드에 넣는다 (화면에는 보이지 않음). 편집기에서 `initReportToken`을 실행해도 된다. 바꾸려면 `report_token`에 `rotate: true`를 보내거나 스크립트 속성에서 지우고 다시 만든다.

## 알려진 한계

- 틀린 토큰 잠금은 웹 앱이 요청한 쪽을 구별하지 못해서 전체에 걸린다. 누군가 URL로 틀린 토큰을 계속 보내면 그동안 내 요청도 막힌다.
- 시트 저장소(`90_gas_main.js`)는 실제 구글 시트에서 아직 돌려 보지 않았다. 자동 테스트는 같은 동작을 메모리 저장소로 확인한다.
- 쿠팡 메일의 상품명(메모 힌트) 찾기는 실제 메일 샘플 없이 요구사항 문서의 표 설명만 보고 만들었다.

## 글꼴과 이모지 출처

- 이 앱에는 토스팀에서 제공한 토스페이스가 적용되어 있습니다. (`pwa/img/emoji/`, 원본 그림을 바꾸지 않고 몇 개만 씀. 빠른 버튼 그림 28개는 `pwa/img/emoji/toss/`에 원본 SVG 그대로 두고 라이선스 전문을 `LICENSE.txt`로 같이 둠)
- 기본 글꼴: 프리텐다드 (SIL OFL 1.1, `pwa/fonts/Pretendard-LICENSE.txt`).
- 머니그라피 Rounded (저작권 (주)비바리퍼블리카)는 재배포가 금지라 저장소에 두지 않는다. 설정 > 글꼴에서 자기 휴대폰의 글꼴 파일을 고르면 그 기기의 IndexedDB에만 저장해 입힌다 (`pwa/js/font.js`).

가게 앱 아이콘(스타벅스, 쿠팡 등)은 저장소에 없습니다. 목록을 볼 때 애플 앱스토어 이미지 서버에서 그 앱의 아이콘을 불러오고, 못 불러오면 이모지로 보입니다. 각 아이콘의 권리는 그 회사에 있습니다.
