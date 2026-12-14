// 목록의 가게 아이콘: 가맹점 이름이 아는 가게와 맞으면 그 가게 앱 아이콘을 보인다.
// 저장소가 공개라 로고 파일은 저장소에 두지 않는다. 화면을 열 때 애플 앱스토어 서버에서
// 그 앱의 아이콘을 불러온다 (주소는 iTunes lookup API의 artworkUrl512, 2026-12-14 확인).
// 못 불러오면 원래 이모지 동그라미로 돌아간다. 쿠팡이츠는 쿠팡보다 먼저 맞춘다.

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
];

// 가맹점 이름(없으면 출처)으로 가게를 찾는다. 쿠팡 주문은 출처만으로도 쿠팡이다.
export function brandFor(t) {
  const text = [t.merchant, t.source === 'COUPANG' ? '쿠팡' : ''].filter(Boolean).join(' ');
  if (!text) return null;
  const b = BRANDS.find((x) => x.test.test(text));
  return b ? { id: b.id, name: b.name, url: ART + b.src } : null;
}
