import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brandFor, BRANDS } from '../pwa/js/brands.js';

const id = (merchant, source = 'HANA_BANK') => brandFor({ merchant, source })?.id ?? null;

test('가게 이름으로 앱 아이콘을 고른다', () => {
  assert.equal(id('스타벅스 역삼점'), 'starbucks');
  assert.equal(id('메가MGC커피 선릉역점'), 'mega');
  assert.equal(id('메가커피'), 'mega');
  assert.equal(id('컴포즈커피 강남점'), 'compose');
  assert.equal(id('GS25 역삼점'), 'gs25');
  assert.equal(id('지에스25'), 'gs25');
  assert.equal(id('CU 선릉점'), 'cu');
  assert.equal(id('씨유(CU)역삼'), 'cu');
  assert.equal(id('세븐일레븐 강남'), 'seven');
  assert.equal(id('토스'), 'toss');
  assert.equal(id('배달의민족'), 'baemin');
  assert.equal(id('더벤티 역삼'), 'venti');
});

test('쿠팡이츠는 쿠팡보다 먼저, 쿠팡 주문은 출처만으로도 쿠팡', () => {
  assert.equal(id('쿠팡이츠'), 'coupangeats');
  assert.equal(id('쿠팡'), 'coupang');
  assert.equal(id('', 'COUPANG'), 'coupang');
});

test('마트, 패스트푸드, 쇼핑, 구독도 고른다', () => {
  const cases = {
    '이마트24 역삼점': 'emart24', '이마트 성수점': 'emart', '홈플러스 강서점': 'homeplus',
    '롯데마트 서울역점': 'lottemart', '코스트코 양재': 'costco', '다이소 강남역점': 'daiso',
    '올리브영 강남본점': 'oliveyoung', '맥도날드 역삼DT': 'mcdonalds', '버거킹 선릉': 'burgerking',
    '맘스터치 역삼': 'momstouch', 'KFC 강남': 'kfc', '써브웨이 역삼': 'subway',
    '파리바게뜨 역삼': 'parisbaguette', '뚜레쥬르 선릉': 'touslesjours', '배스킨라빈스 강남': 'baskin',
    '마켓컬리': 'kurly', '컬리': 'kurly', '무신사': 'musinsa', '11번가': '11st', 'G마켓': 'gmarket',
    '요기요': 'yogiyo', '카카오페이': 'kakaopay', '네이버페이': 'naverpay', '카카오T 택시': 'kakaot',
    '코레일': 'korail', '넷플릭스': 'netflix', 'YouTube Premium': 'youtube',
    'CLAUDE.AI SUBSCRIPTION': 'claude', '클로드': 'claude', 'ANTHROPIC': 'claude', '앤트로픽': 'claude',
  };
  for (const [m, want] of Object.entries(cases)) assert.equal(id(m), want, m);
});

test('비슷한 이름끼리 섞이지 않는다', () => {
  assert.equal(id('카카오T'), 'kakaot');
  assert.equal(id('카카오페이'), 'kakaopay');
  assert.equal(id('카카오톡 선물하기'), null);
  assert.equal(id('이마트24'), 'emart24');
  assert.equal(id('브로컬리 샐러드'), null);
  assert.equal(id('1100원'), null);
  assert.equal(id('카카오페이 스타벅스'), 'starbucks');
});

test('헷갈리는 이름은 고르지 않는다', () => {
  assert.equal(id('이삭토스트 역삼점'), null);
  assert.equal(id('메가박스 코엑스'), null);
  assert.equal(id('CUBE 스터디카페'), null);
  assert.equal(id('김밥천국'), null);
  assert.equal(id(''), null);
});

test('아이콘 주소는 모두 애플 앱스토어 이미지 서버의 https 주소', () => {
  for (const b of BRANDS) {
    const u = new URL(brandFor({ merchant: b.name, source: 'HANA_BANK' }).url);
    assert.equal(u.protocol, 'https:');
    assert.equal(u.host, 'is1-ssl.mzstatic.com');
  }
});
