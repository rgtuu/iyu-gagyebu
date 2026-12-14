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
