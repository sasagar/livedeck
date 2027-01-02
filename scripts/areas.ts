/** `bun run city <id>` で作れる街。座標は [経度, 緯度] */
export interface AreaPlan {
  name: string; landmark: string;
  /** カメラが見る中心 */ center: [number, number];
  /** 建物を集める市区町村（政令市は区）のコード */ cities: string[];
  /** 建物を集める半径。m */ radius: number;
  /** 目印として色を変える建物。その点を含むか、いちばん近いもの */ marks: [number, number][];
  /** PLATEAU に建物がない街。国土地理院の地図の建物の形を立ち上げる。地図に高さはないので、heights のほかは仮の高さになる */ footprints?: boolean;
  /** [経度, 緯度, 高さ m]。その点を含む建物の高さ */ heights?: [number, number, number][];
  /** [経度, 緯度, 高さ m]。管制塔を立てる */ towers?: [number, number, number][];
  /** 空港。滑走路と誘導路を明るく描く（地図の「特定地区」の線。街なかでは公園などにも使われる） */ airport?: boolean;
  /** m。orbit は回る半径、altitude は高さ、lookAt は目印の高さ */ camera: { orbit: number; altitude: number; lookAt: number };
}

export const PLANS: Record<string, AreaPlan> = {
  haneda: {
    name: '羽田空港', landmark: '東京国際空港 管制塔', center: [139.78394, 35.55167], cities: ['13111', '14131'], radius: 1900, airport: true,
    marks: [[139.78394, 35.55167]], camera: { orbit: 400, altitude: 270, lookAt: 10 },
  },
  fukuoka: {
    name: '福岡空港', landmark: '国内線ターミナル', center: [130.448, 33.597], cities: ['40132'], radius: 1900, airport: true,
    marks: [[130.44701, 33.59849]], camera: { orbit: 400, altitude: 270, lookAt: 10 },
  },
  itami: {
    name: '伊丹空港', landmark: '大阪国際空港 ターミナル', center: [135.441, 34.7905], cities: ['27203'], radius: 1900, airport: true,
    marks: [[135.44175, 34.79032], [135.44158, 34.7908]], camera: { orbit: 400, altitude: 270, lookAt: 10 },
  },
  'naha-airport': {
    name: '那覇空港', landmark: 'ターミナル', center: [127.6505, 26.2065], cities: ['47201'], radius: 1900, airport: true,
    marks: [[127.65093, 26.20418], [127.64984, 26.20708]], camera: { orbit: 400, altitude: 270, lookAt: 10 },
  },
  kumamoto: {
    name: '熊本空港', landmark: '阿蘇くまもと空港', center: [130.86064, 32.8355], cities: ['43443', '43101'], radius: 1700, airport: true,
    marks: [[130.86064, 32.8355]], camera: { orbit: 400, altitude: 270, lookAt: 10 },
  },
  niigata: {
    name: '新潟空港', landmark: '新潟空港事務所', center: [139.11127, 37.95248], cities: ['15102'], radius: 1900, airport: true,
    marks: [[139.11127, 37.95248]], camera: { orbit: 400, altitude: 270, lookAt: 10 },
  },
  matsuyama: {
    name: '松山空港', landmark: 'ターミナル', center: [132.704, 33.829], cities: ['38201'], radius: 1900, airport: true,
    marks: [[132.704, 33.829]], camera: { orbit: 400, altitude: 270, lookAt: 10 },
  },
  takamatsu: {
    name: '高松空港', landmark: '高松空港の塔', center: [134.018, 34.219], cities: ['37201'], radius: 1900, airport: true,
    marks: [[134.01733, 34.21834]], camera: { orbit: 400, altitude: 270, lookAt: 10 },
  },
  naha: {
    name: '那覇', landmark: '沖縄県庁', center: [127.68089, 26.21243], cities: ['47201'], radius: 1200,
    marks: [[127.68089, 26.21243]], camera: { orbit: 330, altitude: 210, lookAt: 60 },
  },
  // 管制塔87.3mは公表値。ターミナルは階数からの推定
  narita: {
    name: '成田空港', landmark: '管制塔', center: [140.38586, 35.76994], cities: [], radius: 1900, airport: true, footprints: true,
    heights: [[140.38472, 35.76414, 25], [140.38759, 35.77325, 25], [140.38924, 35.77291, 25], [140.39255, 35.77552, 15], [140.38497, 35.77836, 18], [140.38538, 35.77936, 18], [140.3865, 35.78103, 12]], towers: [[140.38586, 35.76994, 87.3]],
    marks: [[140.38586, 35.76994], [140.38472, 35.76414], [140.38759, 35.77325]], camera: { orbit: 560, altitude: 270, lookAt: 10 },
  },
  // 高さはすべて推定
  kansai: {
    name: '関西空港', landmark: '第1ターミナル', center: [135.24495, 34.43436], cities: [], radius: 1900, airport: true, footprints: true,
    heights: [[135.24495, 34.43436, 30], [135.24285, 34.43684, 40], [135.23099, 34.43704, 10], [135.23225, 34.43886, 10]],
    marks: [[135.24495, 34.43436]], camera: { orbit: 560, altitude: 270, lookAt: 10 },
  },
  // 管制塔86.8mは OpenStreetMap、第1ターミナル約30mは建築データベースの値。ほかは推定
  chubu: {
    name: '中部空港', landmark: '管制塔', center: [136.81296, 34.85886], cities: [], radius: 1900, airport: true, footprints: true,
    heights: [[136.81296, 34.85886, 30], [136.8159, 34.85289, 14]], towers: [[136.81418, 34.86265, 86.8]],
    marks: [[136.81418, 34.86265], [136.81296, 34.85886]], camera: { orbit: 480, altitude: 270, lookAt: 10 },
  },
  // 国内線ターミナル約24mは建築データベースの値。ほかは推定
  chitose: {
    name: '新千歳空港', landmark: '国内線ターミナル', center: [141.68006, 42.7874], cities: [], radius: 1900, airport: true, footprints: true,
    heights: [[141.68006, 42.7874, 24.4], [141.67616, 42.7863, 22]], towers: [[141.67691, 42.78298, 50]],
    marks: [[141.68006, 42.7874]], camera: { orbit: 480, altitude: 270, lookAt: 10 },
  },
  // 高さはすべて推定
  kobe: {
    name: '神戸空港', landmark: '第1ターミナル', center: [135.22828, 34.63666], cities: [], radius: 1900, airport: true, footprints: true,
    heights: [[135.22828, 34.63666, 18], [135.22558, 34.63768, 12]],
    marks: [[135.22828, 34.63666]], camera: { orbit: 400, altitude: 270, lookAt: 10 },
  },
  // 高さはすべて推定
  sendai: {
    name: '仙台空港', landmark: 'ターミナル', center: [140.93007, 38.1383], cities: [], radius: 1900, airport: true, footprints: true,
    heights: [[140.93007, 38.1383, 22]], towers: [[140.92646, 38.13797, 45]],
    marks: [[140.93007, 38.1383]], camera: { orbit: 400, altitude: 270, lookAt: 10 },
  },
  // 高さはすべて推定
  hiroshima: {
    name: '広島空港', landmark: 'ターミナル', center: [132.91857, 34.43978], cities: [], radius: 1900, airport: true, footprints: true,
    heights: [[132.91857, 34.43978, 20]],
    marks: [[132.91857, 34.43978]], camera: { orbit: 400, altitude: 270, lookAt: 10 },
  },
  // 高さはすべて推定
  kagoshima: {
    name: '鹿児島空港', landmark: '国内線ターミナル', center: [130.71617, 31.80117], cities: [], radius: 1900, airport: true, footprints: true,
    heights: [[130.71617, 31.80117, 18], [130.71465, 31.80307, 12]],
    marks: [[130.71617, 31.80117]], camera: { orbit: 400, altitude: 270, lookAt: 10 },
  },
  // 高さはすべて推定
  nagasaki: {
    name: '長崎空港', landmark: 'ターミナル', center: [129.92238, 32.91413], cities: [], radius: 1900, airport: true, footprints: true,
    heights: [[129.92238, 32.91413, 18]],
    marks: [[129.92238, 32.91413]], camera: { orbit: 400, altitude: 270, lookAt: 10 },
  },
  // 高さはすべて推定
  komatsu: {
    name: '小松空港', landmark: 'ターミナル', center: [136.4135, 36.4019], cities: [], radius: 1900, airport: true, footprints: true,
    heights: [[136.4135, 36.4019, 18]],
    marks: [[136.4135, 36.4019]], camera: { orbit: 400, altitude: 270, lookAt: 10 },
  },
  shizuoka: {
    name: '静岡空港', landmark: 'ターミナル', center: [138.17942, 34.79534], cities: ['22226', '22424', '22209'], radius: 1900, airport: true,
    marks: [[138.17942, 34.79534]], camera: { orbit: 400, altitude: 270, lookAt: 10 },
  },
};
