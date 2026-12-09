'use strict';

const COUNTY_DEFS = [
  { name: '承德市', code: '130800', level: '市', group: '市区', sort: 0, status: 'ACTIVE' },
  { name: '双桥区', code: '130802', level: '区', group: '市区', sort: 1, status: 'ACTIVE' },
  { name: '双滦区', code: '130803', level: '区', group: '市区', sort: 2, status: 'ACTIVE' },
  { name: '鹰手营子矿区', code: '130804', level: '区', group: '市区', sort: 3, status: 'ACTIVE' },
  { name: '承德县', code: '130821', level: '县', group: '县', sort: 4, status: 'ACTIVE' },
  { name: '兴隆县', code: '130822', level: '县', group: '县', sort: 5, status: 'ACTIVE' },
  { name: '滦平县', code: '130824', level: '县', group: '县', sort: 6, status: 'ACTIVE' },
  { name: '隆化县', code: '130825', level: '县', group: '县', sort: 7, status: 'ACTIVE' },
  { name: '丰宁满族自治县', code: '130826', level: '自治县', group: '自治县', sort: 8, status: 'ACTIVE' },
  { name: '宽城满族自治县', code: '130827', level: '自治县', group: '自治县', sort: 9, status: 'ACTIVE' },
  { name: '围场满族蒙古族自治县', code: '130828', level: '自治县', group: '自治县', sort: 10, status: 'ACTIVE' },
  { name: '平泉市', code: '130881', level: '县级市', group: '县级市', sort: 11, status: 'ACTIVE' }
];
const CHENGDE_AREAS = COUNTY_DEFS.filter(item => item.name !== '承德市').map(item => item.name);

const REGIONS = [
  { name: '承德地区', areas: CHENGDE_AREAS.slice() }
];

const ALIASES = {
  '承德市': '承德地区', '济南市': '承德地区', '石家庄市': '承德地区',
  '北京市': '承德地区', '天津市': '承德地区',
  '丰宁县': '承德地区', '宽城县': '承德地区', '围场县': '承德地区', '平泉县': '承德地区'
};

function regionForCounty(county) {
  const value = String(county || '').trim();
  if (!value) return '';
  return '承德地区';
}

function areasForRegion(regionName, customAreas) {
  if (Array.isArray(customAreas) && customAreas.length) {
    return customAreas.map(item => String(item || '').trim()).filter(item => CHENGDE_AREAS.includes(item));
  }
  return CHENGDE_AREAS.slice();
}

module.exports = { COUNTY_DEFS, CHENGDE_AREAS, REGIONS, ALIASES, regionForCounty, areasForRegion };
