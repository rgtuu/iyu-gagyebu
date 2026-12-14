// 목록의 가게 아이콘: 가맹점 이름이 아는 가게와 맞으면 그 가게 앱 아이콘을 보인다.
// 저장소가 공개라 로고 파일은 저장소에 두지 않는다. 화면을 열 때 애플 앱스토어 서버에서
// 그 앱의 아이콘을 불러온다 (주소는 iTunes lookup API의 artworkUrl512, 2026-12-14 확인).
// 못 불러오면 원래 이모지 동그라미로 돌아간다. 쿠팡이츠는 쿠팡보다, 이마트24는 이마트보다 먼저 맞춘다.
// 롯데리아(롯데잇츠 공용 앱)와 던킨(해피오더 공용 앱)은 자기 앱이 없어 뺐다.

const ART = 'https://is1-ssl.mzstatic.com/image/thumb/';

export const BRANDS = [
  { id: 'coupangeats', name: '쿠팡이츠', test: /쿠팡\s*이츠|coupang\s*eats/i,
    src: 'Purple221/v4/0e/59/64/0e59641b-298d-27d6-9f9d-3e5f7183910b/AppIcon-0-0-1x_U007ephone-0-11-0-85-220.png/512x512bb.jpg' },
  { id: 'coupang', name: '쿠팡', test: /쿠팡|coupang/i,
    src: 'Purple211/v4/f3/bc/f5/f3bcf54e-d531-6885-e07e-ef329db9b12a/AppIcon-0-0-1x_U007emarketing-0-11-0-sRGB-85-220.png/512x512bb.jpg' },
  { id: 'baemin', name: '배달의민족', test: /배달의\s*민족|배민|우아한형제들|baemin/i,
    src: 'Purple211/v4/a4/d8/4b/a4d84b72-e66a-eac9-c441-af551cc4d471/AppIcon-Default-0-0-1x_U007ephone-0-1-0-sRGB-85-220.png/512x512bb.jpg' },
  // 「토스트」(이삭토스트 등)는 토스가 아니다.
  { id: 'toss', name: '토스', test: /토스(?!트)|비바리퍼블리카|\btoss\b/i,
    src: 'Purple211/v4/d9/65/61/d96561a4-e9a6-0afe-a192-f3a90805986c/AppIcon-0-0-1x_U007ephone-0-1-0-85-220.png/512x512bb.jpg' },
  // 「메가박스」와 헷갈리지 않게 메가 뒤에 커피나 MGC가 붙을 때만.
  { id: 'mega', name: '메가MGC커피', test: /메가\s*(mgc|엠지씨|커피)|mega\s*(mgc|coffee)/i,
    src: 'Purple211/v4/6a/31/d6/6a31d670-d28a-7ce7-9197-d52b8c3892cd/AppIcon-0-0-1x_U007ephone-0-1-0-85-220.png/512x512bb.jpg' },
  { id: 'compose', name: '컴포즈커피', test: /컴포즈|compose\s*coffee/i,
    src: 'Purple211/v4/14/cf/75/14cf75a9-e0e8-c70a-7d33-5d2a92e9012b/AppIcon-0-0-1x_U007ephone-0-1-85-220.png/512x512bb.jpg' },
  { id: 'gs25', name: 'GS25', test: /gs\s*25|지에스\s*(\(gs\))?\s*25/i,
    src: 'Purple221/v4/38/48/39/38483915-57a0-5190-1adf-508979664689/AppIcon-0-0-1x_U007ephone-0-1-0-85-220.png/512x512bb.jpg' },
  // CU는 대문자 두 글자로만, 앞뒤에 다른 영문자가 없을 때.
  { id: 'cu', name: 'CU', test: /씨유|(^|[^A-Za-z])CU(?![A-Za-z])/,
    src: 'Purple211/v4/9f/d2/2c/9fd22cff-28af-a061-c879-3615406ec36e/AppIcon-0-0-1x_U007ephone-0-1-0-85-220.png/512x512bb.jpg' },
  { id: 'seven', name: '세븐일레븐', test: /세븐\s*일레븐|코리아세븐|7\s*-?\s*eleven|7-11/i,
    src: 'Purple211/v4/77/a7/90/77a790f3-6a06-26d3-9acf-0afb4cbc3264/AppIcon-0-0-1x_U007emarketing-0-11-0-85-220.png/512x512bb.jpg' },
  { id: 'starbucks', name: '스타벅스', test: /스타벅스|starbucks/i,
    src: 'Purple221/v4/90/6a/8c/906a8c06-7b1b-3ac9-de4e-633381aa6ff9/AppIcon-0-0-1x_U007emarketing-0-7-0-85-220.png/512x512bb.jpg' },
  { id: 'ediya', name: '이디야', test: /이디야|ediya/i,
    src: 'Purple211/v4/c5/c8/ed/c5c8ed15-a2b6-80a7-97a0-9df6718cb51d/AppIcon-0-0-1x_U007emarketing-0-6-0-85-220.png/512x512bb.jpg' },
  { id: 'twosome', name: '투썸플레이스', test: /투썸|twosome/i,
    src: 'Purple221/v4/e5/58/93/e558939e-3d8e-2b89-6fdf-a1b66dba6bb2/AppIcon-0-0-1x_U007emarketing-0-6-0-85-220.png/512x512bb.jpg' },
  { id: 'paik', name: '빽다방', test: /빽다방|paik'?s?\s*coffee/i,
    src: 'Purple211/v4/52/cb/fe/52cbfea6-c2d0-9d58-69ae-bc9ac7f07a73/ThebornAppIcon-0-0-1x_U007epad-0-1-85-220.png/512x512bb.jpg' },
  { id: 'hollys', name: '할리스', test: /할리스|hollys/i,
    src: 'Purple211/v4/c1/f0/ff/c1f0ff24-b093-93d2-6a0a-e5ba8f5948a1/AppIcon-0-0-1x_U007emarketing-0-3-0-85-220.png/512x512bb.jpg' },
  { id: 'paulbassett', name: '폴바셋', test: /폴\s*바셋|paul\s*bassett/i,
    src: 'Purple221/v4/05/f8/1f/05f81ff4-101b-4ba5-1142-4a0f4c875717/AppIcon-0-0-1x_U007emarketing-0-8-0-85-220.png/512x512bb.jpg' },
  { id: 'coffeebean', name: '커피빈', test: /커피빈|coffee\s*bean/i,
    src: 'Purple211/v4/50/4b/7e/504b7eeb-2c37-379e-ec2e-3a69ab37fd6b/AppIcon-0-0-1x_U007emarketing-0-8-0-85-220.png/512x512bb.jpg' },
  { id: 'tomntoms', name: '탐앤탐스', test: /탐앤탐스|tom\s*n\s*toms/i,
    src: 'Purple221/v4/53/c3/94/53c39434-0e0c-2002-1c53-a0ce6608e2dd/AppIcon-0-0-1x_U007ephone-0-1-85-220.png/512x512bb.jpg' },
  { id: 'venti', name: '더벤티', test: /더\s*벤티|the\s*venti/i,
    src: 'Purple221/v4/63/eb/7b/63eb7bfb-881c-bfd1-885a-b1538eac826e/AppIcon-0-0-1x_U007emarketing-0-7-0-85-220.png/512x512bb.jpg' },
  { id: 'mammoth', name: '매머드커피', test: /매머드|mammoth/i,
    src: 'Purple221/v4/45/d2/08/45d20865-6545-aacd-8430-d85927ede056/AppIcon-0-0-1x_U007ephone-0-1-85-220.png/512x512bb.jpg' },
  // 이마트24는 이마트보다 먼저.
  { id: 'emart24', name: '이마트24', test: /이마트\s*24|emart\s*24/i,
    src: 'Purple211/v4/8f/5a/83/8f5a8379-7e82-2a88-5008-b2cc12c99eda/AppIcon-0-0-1x_U007emarketing-0-8-0-85-220.png/512x512bb.jpg' },
  { id: 'emart', name: '이마트', test: /이마트|e-?mart/i,
    src: 'Purple221/v4/82/e2/10/82e210cb-bbd6-5831-b503-8f3d5fac85c2/AppIcon-0-0-1x_U007emarketing-0-6-0-sRGB-85-220.jpeg/512x512bb.jpg' },
  { id: 'homeplus', name: '홈플러스', test: /홈플러스|homeplus/i,
    src: 'Purple211/v4/7f/b8/3e/7fb83e63-5dc1-974b-4fd8-bebcb3d5058b/AppIcon-0-0-1x_U007emarketing-0-6-0-85-220.png/512x512bb.jpg' },
  { id: 'lottemart', name: '롯데마트', test: /롯데\s*마트|lotte\s*mart/i,
    src: 'Purple211/v4/c8/6d/ca/c86dca9d-185a-6cb4-fc4e-6171f2edbc2c/AppIcon-0-0-1x_U007emarketing-0-7-0-85-220.png/512x512bb.jpg' },
  { id: 'costco', name: '코스트코', test: /코스트코|costco/i,
    src: 'Purple211/v4/d3/86/9d/d3869d74-c798-58af-d39c-4344b8ee7a1d/AppIcon-0-0-1x_U007emarketing-0-8-0-85-220.png/512x512bb.jpg' },
  { id: 'daiso', name: '다이소', test: /다이소|daiso/i,
    src: 'Purple221/v4/db/0e/d5/db0ed5ef-8ab5-60db-9118-f4a9545f3adc/AppIcon-0-0-1x_U007ephone-0-1-85-220.jpeg/512x512bb.jpg' },
  { id: 'oliveyoung', name: '올리브영', test: /올리브\s*영|olive\s*young/i,
    src: 'Purple211/v4/8f/18/d5/8f18d5b1-679f-0b71-1ad3-d4f0b9eac351/AppIcon-0-0-1x_U007ephone-0-1-0-85-220.png/512x512bb.jpg' },
  { id: 'mcdonalds', name: '맥도날드', test: /맥도날드|mcdonald/i,
    src: 'Purple211/v4/4f/aa/4b/4faa4b68-0d95-5810-ad2c-325321f0d7ca/AppIcon-0-0-1x_U007epad-0-1-0-sRGB-85-220.png/512x512bb.jpg' },
  { id: 'burgerking', name: '버거킹', test: /버거킹|burger\s*king/i,
    src: 'Purple211/v4/ac/7d/29/ac7d297d-c595-427f-7766-cb784216e412/AppIcon-0-0-1x_U007ephone-0-1-85-220.png/512x512bb.jpg' },
  { id: 'momstouch', name: '맘스터치', test: /맘스\s*터치|mom'?s\s*touch/i,
    src: 'Purple211/v4/63/72/87/6372870a-a48a-95e4-7368-3e775242f81d/AppIcon-0-0-1x_U007ephone-0-1-0-85-220.png/512x512bb.jpg' },
  { id: 'kfc', name: 'KFC', test: /kfc|케이에프씨/i,
    src: 'Purple221/v4/c1/88/83/c1888388-f809-1b27-6357-695a5e986e95/AppIcon_2026-0-0-1x_U007ephone-0-1-0-85-220.png/512x512bb.jpg' },
  { id: 'subway', name: '써브웨이', test: /써브웨이|서브웨이|subway/i,
    src: 'Purple211/v4/db/c1/db/dbc1dbde-52e8-3332-475b-dd6bc34c8b72/AppIcon-0-0-1x_U007emarketing-0-8-0-85-220.png/512x512bb.jpg' },
  { id: 'parisbaguette', name: '파리바게뜨', test: /파리\s*바게(뜨|트)|paris\s*baguette/i,
    src: 'Purple211/v4/2a/70/40/2a704043-a227-b91a-518d-52e619db6976/AppIcon-0-0-1x_U007emarketing-0-6-0-85-220.png/512x512bb.jpg' },
  { id: 'touslesjours', name: '뚜레쥬르', test: /뚜레쥬르|tous\s*les\s*jours/i,
    src: 'Purple221/v4/45/70/09/457009c7-7dc2-d395-ed9e-4d40ae25fb7c/AppIcon_2-0-0-1x_U007epad-0-1-85-220.png/512x512bb.jpg' },
  { id: 'baskin', name: '배스킨라빈스', test: /배스킨|베스킨|baskin/i,
    src: 'Purple211/v4/74/c5/2d/74c52d2f-3496-5880-cbb7-3b647a71728d/AppIcon-0-0-1x_U007emarketing-0-11-0-85-220.png/512x512bb.jpg' },
  // 「브로컬리」 같은 말은 컬리가 아니다.
  { id: 'kurly', name: '컬리', test: /(^|[^가-힣]|마켓\s*)컬리|kurly/i,
    src: 'Purple211/v4/ae/9b/e3/ae9be39d-1058-30f7-a8ec-8add6792526f/AppIcon-0-0-1x_U007epad-0-1-0-0-85-220.png/512x512bb.jpg' },
  { id: 'musinsa', name: '무신사', test: /무신사|musinsa/i,
    src: 'Purple211/v4/50/ac/15/50ac153c-7d49-ebaf-a070-37e45ac81285/iOS26Appicon-0-0-1x_U007epad-0-1-P3-85-220.png/512x512bb.jpg' },
  { id: '11st', name: '11번가', test: /11\s*번가|11st(?![a-z])/i,
    src: 'Purple221/v4/95/41/be/9541be98-1b35-2a45-5d70-5153a62ae85a/AppIcon-0-0-1x_U007emarketing-0-8-0-sRGB-85-220.png/512x512bb.jpg' },
  { id: 'gmarket', name: 'G마켓', test: /g\s*마켓|지마켓|gmarket/i,
    src: 'Purple211/v4/09/94/ae/0994aeac-06dd-f1e3-b789-d223206c1546/AppIcon-1x_U007ephone-0-1-0-85-220-0.png/512x512bb.jpg' },
  { id: 'yogiyo', name: '요기요', test: /요기요|yogiyo/i,
    src: 'Purple221/v4/3a/89/dd/3a89dd52-1b2c-08dc-a362-345fb5c4019b/AppIcon-0-0-1x_U007epad-0-1-0-85-220.png/512x512bb.jpg' },
  // 카카오T(택시)와 카카오페이는 다른 앱. 카카오톡은 어느 쪽도 아니다.
  { id: 'kakaot', name: '카카오T', test: /카카오\s*t(?![a-z])|카카오\s*택시|카카오\s*모빌리티|kakao\s*t(?![a-z])/i,
    src: 'Purple221/v4/dd/e9/ab/dde9ab29-01ba-d394-8b6f-32cda2cf0cf6/AppIcon-0-0-1x_U007emarketing-0-7-0-85-220.png/512x512bb.jpg' },
  { id: 'korail', name: '코레일', test: /코레일|korail|한국철도/i,
    src: 'Purple211/v4/bd/bb/3f/bdbb3f90-d3c6-f34f-28b8-2c5843001407/AppIconNew-0-0-1x_U007ephone-0-11-0-85-220.png/512x512bb.jpg' },
  { id: 'netflix', name: '넷플릭스', test: /넷플릭스|netflix/i,
    src: 'Purple221/v4/fa/55/b4/fa55b423-2631-0d22-b5b1-786f735e57c6/AppIcon-0-0-1x_U007epad-0-1-0-sRGB-0-85-220.png/512x512bb.jpg' },
  { id: 'youtube', name: '유튜브', test: /유튜브|youtube/i,
    src: 'Purple211/v4/6c/4b/03/6c4b03a5-e5ed-bc74-e71f-e9f2bb3ec97b/logo_youtube_2024_q4_color-0-0-1x_U007emarketing-0-0-0-7-0-0-0-85-220.png/512x512bb.jpg' },
  { id: 'claude', name: 'Claude', test: /claude|클로드|anthropic|앤트로픽/i,
    src: 'Purple221/v4/dd/20/d6/dd20d632-fc93-aa7f-ebfb-3ef74468496b/AppIcon-0-0-1x_U007epad-0-0-0-1-0-85-220.png/512x512bb.jpg' },
  // 간편결제는 맨 뒤: 가게 이름이 같이 있으면 가게 아이콘이 먼저다.
  { id: 'kakaopay', name: '카카오페이', test: /카카오\s*페이|kakao\s*pay/i,
    src: 'Purple211/v4/57/cc/0a/57cc0af4-05e7-5aea-b5ed-dcb8a35d06ef/AppIcon-0-0-1x_U007emarketing-0-11-0-85-220.png/512x512bb.jpg' },
  { id: 'naverpay', name: '네이버페이', test: /네이버\s*(페이|파이낸셜)|naver\s*pay/i,
    src: 'Purple221/v4/65/9c/f7/659cf71d-3b47-0535-b6dd-f2696142c249/AppIcon-0-0-1x_U007emarketing-0-8-0-sRGB-85-220.png/512x512bb.jpg' },
];

// 가맹점 이름(없으면 출처)으로 가게를 찾는다. 쿠팡 주문은 출처만으로도 쿠팡이다.
export function brandFor(t) {
  const text = [t.merchant, t.source === 'COUPANG' ? '쿠팡' : ''].filter(Boolean).join(' ');
  if (!text) return null;
  const b = BRANDS.find((x) => x.test.test(text));
  return b ? { id: b.id, name: b.name, url: ART + b.src } : null;
}
