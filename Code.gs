const FOODIE_ROOM_TTL_MS = 24 * 60 * 60 * 1000;
const FOODIE_MEMBER_TTL_MS = 90 * 1000;
const FOODIE_ROOM_RESULTS_LIMIT = 40;
const FOODIE_ROOM_RESULTS_CHUNK_SIZE = 4;
const FOODIE_ROOM_CHARS = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const FOODIE_FEEDBACK_CATEGORIES = ["使用體驗", "店家資訊", "功能建議", "其他"];
const FOODIE_SHEET_PROPERTY = "FOODIE_FEEDBACK_SHEET_ID";
const FOODIE_USER_AGENT = "FoodieRestaurantFinder/2.0 (user-triggered OpenStreetMap search)";
const FOODIE_OVERPASS_ENDPOINTS = [
  "https://ovp.dresel.systems/api-as/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
  "https://overpass-api.de/api/interpreter"
];
const FOODIE_CUISINES = {
  "韓式": ["korean", "korea", "한국", "한식", "韓式", "韓國", "韓食", "韓味", "bibimbap", "kimchi", "bulgogi", "tteokbokki", "gimbap", "kimbap"],
  "日式": ["japanese", "japan", "日式", "日本", "壽司", "拉麵", "sushi", "ramen"],
  "台式": ["taiwanese", "taiwan", "台式", "台灣", "台菜"],
  "義式": ["italian", "義式", "義大利", "pizza", "pasta"],
  "火鍋": ["hot pot", "hotpot", "火鍋", "鍋物"],
  "素食": ["vegetarian", "vegan", "素食", "蔬食"],
  "早午餐": ["brunch", "breakfast", "早午餐", "早餐"],
  "燒肉": ["barbecue", "bbq", "grill", "燒肉", "烤肉", "yakitori"],
  "泰式": ["thai", "泰式", "泰國"],
  "中式": ["chinese", "中式", "中華", "中國"]
};

function doGet(e) {
  const params = (e && e.parameter) || {};
  const path = String(params.path || "/api/info");
  let payload = {};
  try {
    payload = params.payload ? JSON.parse(params.payload) : {};
  } catch (error) {
    return foodieOutput_({ error: "搜尋條件格式不正確。" }, params.callback);
  }

  let result;
  try {
    result = foodieRead_(path, payload, params);
  } catch (error) {
    result = { error: String(error && error.message || "Foodie 雲端服務暫時無法使用。") };
  }
  return foodieOutput_(result, params.callback);
}

function doPost(e) {
  let request = {};
  try {
    request = JSON.parse(e && e.postData && e.postData.contents || "{}");
  } catch (error) {
    return foodieJson_({ error: "資料格式不正確。" });
  }

  try {
    const result = foodieWrite_(String(request.path || ""), request.body || {});
    return foodieJson_(result);
  } catch (error) {
    return foodieJson_({ error: String(error && error.message || "Foodie 雲端服務暫時無法使用。") });
  }
}

function initializeFoodie() {
  const spreadsheet = foodieFeedbackSpreadsheet_();
  Logger.log("Foodie 回饋 Google 試算表：" + spreadsheet.getUrl());
  return spreadsheet.getUrl();
}

function foodieRead_(path, payload, params) {
  if (path === "/api/info") return { restaurantSource: "OpenStreetMap", feedbackSource: "Google Sheets", roomVoting: true };
  if (path === "/api/restaurants") return foodieSearch_(payload);
  if (path === "/api/geocode") {
    const location = foodieClean_(payload.location, 160);
    if (!location) throw new Error("請先輸入地點。");
    return foodieGeocode_(location);
  }

  const roomMatch = path.match(/^\/api\/rooms\/([A-Z0-9]{6,12})$/i);
  if (roomMatch) {
    const room = foodieGetRoom_(roomMatch[1].toUpperCase());
    if (!room) throw new Error("找不到這個聚餐代碼，請確認代碼或重新建立聚餐。");
    return foodiePublicRoom_(room);
  }

  if (path === "/api/feedback/status") {
    return { saved: foodieFeedbackExists_(foodieClean_(payload.id || params.id, 80)) };
  }
  throw new Error("找不到這個 API。");
}

function foodieWrite_(path, body) {
  if (path === "/api/feedback") return foodieAppendFeedback_(body);
  if (path === "/api/rooms") return foodieCreateRoom_(body);

  const roomActionMatch = path.match(/^\/api\/rooms\/([A-Z0-9]{6,12})\/(results|votes|draw)$/i);
  if (roomActionMatch) {
    const code = roomActionMatch[1].toUpperCase();
    if (roomActionMatch[2] === "results") return foodieSaveRoomResults_(code, body);
    if (roomActionMatch[2] === "votes") return foodieSaveRoomVote_(code, body);
    if (roomActionMatch[2] === "draw") return foodieDrawRoom_(code, body);
  }

  const memberMatch = path.match(/^\/api\/rooms\/([A-Z0-9]{6,12})\/members$/i);
  if (memberMatch) return foodieSaveMember_(memberMatch[1].toUpperCase(), body);
  throw new Error("找不到這個 API。");
}

function foodieOutput_(value, callback) {
  const safeCallback = String(callback || "");
  if (safeCallback && /^[A-Za-z_$][0-9A-Za-z_$]{0,80}$/.test(safeCallback)) {
    return ContentService.createTextOutput(safeCallback + "(" + JSON.stringify(value) + ");")
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return foodieJson_(value);
}

function foodieJson_(value) {
  return ContentService.createTextOutput(JSON.stringify(value))
    .setMimeType(ContentService.MimeType.JSON);
}

function foodieCreateRoom_(body) {
  const code = foodieClean_(body.code, 12).toUpperCase();
  if (!/^[A-Z0-9]{6,12}$/.test(code)) throw new Error("聚餐代碼格式不正確，請重新建立。 ");
  const radius = ["3", "5", "10"].indexOf(String(body.radius)) >= 0 ? String(body.radius) : "5";
  const mealPeriod = foodieMealPeriod_(body.mealPeriod);
  const room = {
    code: code,
    location: foodieClean_(body.location, 120),
    radius: radius,
    mealPeriod: mealPeriod,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    members: {}
  };
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const props = PropertiesService.getScriptProperties();
    if (props.getProperty(foodieRoomKey_(code))) throw new Error("聚餐代碼已使用，請再建立一次。 ");
    props.setProperty(foodieRoomKey_(code), JSON.stringify(room));
  } finally {
    lock.releaseLock();
  }
  return { code: code };
}

function foodieSaveMember_(code, body) {
  const memberId = foodieClean_(body.memberId, 80);
  if (!memberId) throw new Error("缺少參與者識別碼。");
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const props = PropertiesService.getScriptProperties();
    const key = foodieRoomKey_(code);
    const raw = props.getProperty(key);
    if (!raw) throw new Error("找不到這個聚餐代碼，請確認代碼或重新建立聚餐。");
    const room = JSON.parse(raw);
    if (Date.now() - Number(room.updatedAt || room.createdAt) > FOODIE_ROOM_TTL_MS) {
      props.deleteProperty(key);
      throw new Error("這個共享聚餐已過期，請重新建立。");
    }
    const now = Date.now();
    const previous = room.members && room.members[memberId];
    room.members = room.members || {};
    Object.keys(room.members).forEach(function (id) {
      if (now - Number(room.members[id].updatedAt || now) > FOODIE_MEMBER_TTL_MS) delete room.members[id];
    });
    let budget = Number(body.budget);
    if (!Number.isFinite(budget)) budget = 500;
    budget = Math.max(1, Math.min(Math.floor(budget), 1000000));
    room.members[memberId] = {
      memberId: memberId,
      name: foodieClean_(body.name, 24) || "用餐者",
      budget: budget,
      cuisines: foodieCleanList_(body.cuisines),
      customCuisines: foodieCleanList_(body.customCuisines),
      avoid: foodieCleanList_(body.avoid),
      customAvoid: foodieCleanList_(body.customAvoid),
      joinedAt: previous ? previous.joinedAt : now,
      updatedAt: now
    };
    if (["早餐", "早午餐", "午餐", "晚餐", "宵夜"].indexOf(body.mealPeriod) >= 0) room.mealPeriod = body.mealPeriod;
    room.updatedAt = now;
    props.setProperty(key, JSON.stringify(room));
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

function foodieGetRoom_(code) {
  const raw = PropertiesService.getScriptProperties().getProperty(foodieRoomKey_(code));
  if (!raw) return null;
  const room = JSON.parse(raw);
  if (Date.now() - Number(room.updatedAt || room.createdAt) > FOODIE_ROOM_TTL_MS) return null;
  const shared = foodieReadRoomSharedData_(code);
  room.resultSetId = shared.resultSetId;
  room.restaurants = shared.restaurants;
  room.votes = shared.votes;
  room.draw = shared.draw;
  room.nextPageToken = shared.nextPageToken;
  return room;
}

function foodiePublicRoom_(room) {
  const now = Date.now();
  const members = Object.keys(room.members || {}).map(function (id) { return room.members[id]; })
    .filter(function (member) { return now - Number(member.updatedAt || now) <= FOODIE_MEMBER_TTL_MS; })
    .sort(function (a, b) { return Number(a.joinedAt) - Number(b.joinedAt); });
  const activeMemberIds = {};
  members.forEach(function (member) { activeMemberIds[member.memberId] = true; });
  const votes = (room.votes || []).filter(function (vote) { return activeMemberIds[vote.memberId]; });
  return {
    code: room.code,
    location: room.location,
    radius: room.radius,
    mealPeriod: room.mealPeriod,
    createdAt: room.createdAt,
    members: members,
    resultSetId: room.resultSetId || "",
    restaurants: room.restaurants || [],
    votes: votes,
    draw: room.draw || null,
    nextPageToken: room.nextPageToken || ""
  };
}

function foodieSaveRoomResults_(code, body) {
  const memberId = foodieClean_(body.memberId, 80);
  if (!Array.isArray(body.restaurants)) throw new Error("店家清單格式不正確。");
  const restaurants = [];
  const seen = {};
  body.restaurants.slice(0, FOODIE_ROOM_RESULTS_LIMIT).forEach(function (restaurant) {
    if (!restaurant || typeof restaurant !== "object") return;
    const id = foodieClean_(restaurant.id, 120);
    const name = foodieClean_(restaurant.name, 120);
    if (!id || !name || seen[id]) return;
    seen[id] = true;
    const distance = Number(restaurant.distance);
    restaurants.push({
      id: id,
      name: name,
      cuisine: foodieClean_(restaurant.cuisine, 30),
      emoji: foodieClean_(restaurant.emoji, 12) || "🍽️",
      distance: Number.isFinite(distance) ? Math.max(0, Math.min(distance, 1000)) : null,
      area: foodieClean_(restaurant.area, 80),
      address: foodieClean_(restaurant.address, 180)
    });
  });

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const props = PropertiesService.getScriptProperties();
    const roomData = foodieRequireActiveRoomMember_(props, code, memberId);
    const metaKey = foodieRoomResultsKey_(code);
    let previous = {};
    try { previous = JSON.parse(props.getProperty(metaKey) || "{}"); } catch (error) { previous = {}; }
    const resultSetId = Utilities.getUuid();
    const chunkCount = Math.ceil(restaurants.length / FOODIE_ROOM_RESULTS_CHUNK_SIZE);
    for (let index = 0; index < chunkCount; index++) {
      const start = index * FOODIE_ROOM_RESULTS_CHUNK_SIZE;
      props.setProperty(foodieRoomResultsChunkKey_(code, resultSetId, index), JSON.stringify(restaurants.slice(start, start + FOODIE_ROOM_RESULTS_CHUNK_SIZE)));
    }
    props.setProperty(metaKey, JSON.stringify({ resultSetId: resultSetId, count: restaurants.length, chunkCount: chunkCount, nextPageToken: foodieClean_(body.nextPageToken, 40), updatedAt: Date.now() }));
    props.deleteProperty(foodieRoomVotesKey_(code));
    roomData.room.updatedAt = Date.now();
    props.setProperty(roomData.key, JSON.stringify(roomData.room));
    foodieDeleteRoomResultChunks_(props, code, previous);
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

function foodieSaveRoomVote_(code, body) {
  const memberId = foodieClean_(body.memberId, 80);
  const resultSetId = foodieClean_(body.resultSetId, 80);
  if (!Array.isArray(body.restaurantIds)) throw new Error("請先選擇想吃的店家。");
  if (body.restaurantIds.length > 3) throw new Error("每人最多選 3 家店。");
  const selectedIds = [];
  body.restaurantIds.forEach(function (value) {
    const id = foodieClean_(value, 120);
    if (id && selectedIds.indexOf(id) < 0) selectedIds.push(id);
  });
  if (!selectedIds.length) throw new Error("請至少選 1 家想吃的店家。");

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const props = PropertiesService.getScriptProperties();
    const roomData = foodieRequireActiveRoomMember_(props, code, memberId);
    const shared = foodieReadRoomSharedData_(code);
    if (!shared.resultSetId || resultSetId !== shared.resultSetId) throw new Error("店家清單已更新，請重新選擇。");
    const available = {};
    shared.restaurants.forEach(function (restaurant) { available[restaurant.id] = true; });
    if (selectedIds.some(function (id) { return !available[id]; })) throw new Error("選擇的店家不在目前清單中，請重新選擇。");

    const votesKey = foodieRoomVotesKey_(code);
    let voteData = {};
    try { voteData = JSON.parse(props.getProperty(votesKey) || "{}"); } catch (error) { voteData = {}; }
    if (voteData.resultSetId !== shared.resultSetId) voteData = { resultSetId: shared.resultSetId, ballots: {}, draw: null };
    voteData.ballots = voteData.ballots || {};
    const member = roomData.room.members[memberId];
    voteData.ballots[memberId] = {
      memberId: memberId,
      name: foodieClean_(member.name, 24) || "用餐者",
      restaurantIds: selectedIds,
      updatedAt: Date.now()
    };
    voteData.draw = null;
    props.setProperty(votesKey, JSON.stringify(voteData));
    roomData.room.updatedAt = Date.now();
    props.setProperty(roomData.key, JSON.stringify(roomData.room));
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

function foodieDrawRoom_(code, body) {
  const memberId = foodieClean_(body.memberId, 80);
  const resultSetId = foodieClean_(body.resultSetId, 80);
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const props = PropertiesService.getScriptProperties();
    const roomData = foodieRequireActiveRoomMember_(props, code, memberId);
    const shared = foodieReadRoomSharedData_(code);
    if (!shared.resultSetId || resultSetId !== shared.resultSetId) throw new Error("店家清單已更新，請重新整理結果。");
    const now = Date.now();
    const activeMembers = Object.keys(roomData.room.members || {}).map(function (id) { return roomData.room.members[id]; })
      .filter(function (member) { return now - Number(member.updatedAt || now) <= FOODIE_MEMBER_TTL_MS; });
    const activeVotes = {};
    shared.votes.forEach(function (vote) { activeVotes[vote.memberId] = vote; });
    const missingVotes = activeMembers.filter(function (member) { return !activeVotes[member.memberId] || !activeVotes[member.memberId].restaurantIds.length; });
    if (missingVotes.length) throw new Error("還有 " + missingVotes.length + " 位夥伴尚未送出選擇。");

    const restaurantsById = {};
    shared.restaurants.forEach(function (restaurant) { restaurantsById[restaurant.id] = restaurant; });
    const votePool = [];
    activeMembers.forEach(function (member) {
      activeVotes[member.memberId].restaurantIds.forEach(function (id) {
        if (restaurantsById[id]) votePool.push(id);
      });
    });
    if (!votePool.length) throw new Error("目前沒有有效的店家票數，請重新投票。");
    const winnerId = votePool[Math.floor(Math.random() * votePool.length)];
    const voteData = {
      resultSetId: shared.resultSetId,
      ballots: {},
      draw: { resultSetId: shared.resultSetId, round: Number(shared.draw && shared.draw.round || 0) + 1, winnerId: winnerId, drawnAt: now }
    };
    shared.votes.forEach(function (vote) { voteData.ballots[vote.memberId] = vote; });
    props.setProperty(foodieRoomVotesKey_(code), JSON.stringify(voteData));
    roomData.room.updatedAt = now;
    props.setProperty(roomData.key, JSON.stringify(roomData.room));
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

function foodieRequireActiveRoomMember_(props, code, memberId) {
  if (!memberId) throw new Error("缺少參與者識別碼。");
  const key = foodieRoomKey_(code);
  const raw = props.getProperty(key);
  if (!raw) throw new Error("找不到這個聚餐代碼，請確認代碼或重新建立聚餐。");
  const room = JSON.parse(raw);
  const now = Date.now();
  if (now - Number(room.updatedAt || room.createdAt) > FOODIE_ROOM_TTL_MS) throw new Error("這個共享聚餐已過期，請重新建立。");
  const member = room.members && room.members[memberId];
  if (!member || now - Number(member.updatedAt || now) > FOODIE_MEMBER_TTL_MS) throw new Error("聚餐連線已逾時，請重新加入後再試。");
  return { room: room, key: key };
}

function foodieReadRoomSharedData_(code) {
  const props = PropertiesService.getScriptProperties();
  let meta = {};
  try { meta = JSON.parse(props.getProperty(foodieRoomResultsKey_(code)) || "{}"); } catch (error) { meta = {}; }
  const restaurants = [];
  for (let index = 0; index < Number(meta.chunkCount || 0); index++) {
    try {
      const chunk = JSON.parse(props.getProperty(foodieRoomResultsChunkKey_(code, meta.resultSetId, index)) || "[]");
      if (Array.isArray(chunk)) restaurants.push.apply(restaurants, chunk);
    } catch (error) { /* A missing chunk is ignored and clients can refresh the list. */ }
  }
  let voteData = {};
  try { voteData = JSON.parse(props.getProperty(foodieRoomVotesKey_(code)) || "{}"); } catch (error) { voteData = {}; }
  const ballots = voteData.ballots || {};
  const votes = Object.keys(ballots).map(function (id) { return ballots[id]; })
    .filter(function (vote) { return voteData.resultSetId === meta.resultSetId && vote && Array.isArray(vote.restaurantIds); });
  const draw = voteData.resultSetId === meta.resultSetId ? voteData.draw || null : null;
  return { resultSetId: meta.resultSetId || "", restaurants: restaurants, votes: votes, draw: draw, nextPageToken: meta.nextPageToken || "" };
}

function foodieDeleteRoomResultChunks_(props, code, meta) {
  const setId = meta && meta.resultSetId;
  const count = Number(meta && meta.chunkCount || 0);
  if (!setId) return;
  for (let index = 0; index < count; index++) props.deleteProperty(foodieRoomResultsChunkKey_(code, setId, index));
}

function foodieRoomResultsKey_(code) { return "room_" + code + "_results"; }
function foodieRoomResultsChunkKey_(code, resultSetId, index) { return "room_" + code + "_results_" + resultSetId + "_" + index; }
function foodieRoomVotesKey_(code) { return "room_" + code + "_votes"; }

function foodieRoomKey_(code) {
  return "room_" + code;
}

function foodieAppendFeedback_(body) {
  const category = foodieClean_(body.category, 30);
  const message = typeof body.message === "string" ? body.message.trim() : "";
  const id = foodieClean_(body.id, 80);
  if (FOODIE_FEEDBACK_CATEGORIES.indexOf(category) < 0) throw new Error("請選擇有效的回饋類型。");
  if (!message) throw new Error("請先填寫回饋內容。");
  if (message.length > 1000) throw new Error("回饋內容最多 1,000 字。");
  if (!id) throw new Error("回饋識別碼遺失，請重新送出。");

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sheet = foodieFeedbackSheet_();
    sheet.appendRow([
      id,
      Utilities.formatDate(new Date(), "Asia/Taipei", "yyyy-MM-dd HH:mm:ss"),
      foodieSheetText_(category),
      foodieSheetText_(message)
    ]);
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
  return { ok: true };
}

function foodieFeedbackExists_(id) {
  if (!id) return false;
  const props = PropertiesService.getScriptProperties();
  const spreadsheetId = props.getProperty(FOODIE_SHEET_PROPERTY);
  if (!spreadsheetId) return false;
  const sheet = SpreadsheetApp.openById(spreadsheetId).getSheetByName("回饋");
  if (!sheet || sheet.getLastRow() < 2) return false;
  const ids = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getDisplayValues();
  return ids.some(function (row) { return row[0] === id; });
}

function foodieFeedbackSpreadsheet_() {
  const props = PropertiesService.getScriptProperties();
  let id = props.getProperty(FOODIE_SHEET_PROPERTY);
  let spreadsheet;
  if (id) {
    try { spreadsheet = SpreadsheetApp.openById(id); } catch (error) { id = ""; }
  }
  if (!spreadsheet) {
    spreadsheet = SpreadsheetApp.create("Foodie 使用者回饋");
    props.setProperty(FOODIE_SHEET_PROPERTY, spreadsheet.getId());
  }
  let sheet = spreadsheet.getSheetByName("回饋");
  if (!sheet) {
    sheet = spreadsheet.getSheets()[0];
    sheet.setName("回饋");
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(["回饋識別碼", "送出時間（台北）", "回饋類型", "回饋內容"]);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, 4).setFontWeight("bold").setBackground("#edf4e9");
    sheet.setColumnWidth(1, 230);
    sheet.setColumnWidth(2, 170);
    sheet.setColumnWidth(3, 130);
    sheet.setColumnWidth(4, 520);
  }
  return spreadsheet;
}

function foodieFeedbackSheet_() {
  return foodieFeedbackSpreadsheet_().getSheetByName("回饋");
}

function foodieSheetText_(value) {
  const text = String(value || "").trim();
  return /^[\s]*[=+\-@]/.test(text) ? "'" + text : text;
}

function foodieSearch_(body) {
  const location = foodieClean_(body.location, 160);
  if (!location) throw new Error("請先輸入地點。");
  const radius = [3, 5, 10].indexOf(Number(body.radius)) >= 0 ? Number(body.radius) : 5;
  const cuisines = Array.isArray(body.cuisines) ? body.cuisines.map(function (item) { return foodieClean_(item, 60); }).filter(function (item) { return item && item !== "不限"; }).slice(0, 8) : [];
  const raw = foodieOsmRestaurants_(location, radius);
  const ranked = [];
  raw.restaurants.forEach(function (restaurant) {
    const matches = foodieCuisineMatchCount_(restaurant, cuisines);
    if (cuisines.length && matches === 0) return;
    ranked.push({ matches: matches, restaurant: restaurant });
  });
  ranked.sort(function (a, b) {
    return b.matches - a.matches || a.restaurant.distance - b.restaurant.distance || a.restaurant.name.localeCompare(b.restaurant.name, "zh-Hant");
  });
  let offset = parseInt(body.pageToken || "0", 10);
  if (!Number.isFinite(offset) || offset < 0) offset = 0;
  const page = ranked.slice(offset, offset + 20).map(function (item) { return item.restaurant; });
  const next = offset + 20;
  return {
    restaurants: page,
    count: ranked.length,
    locationLabel: raw.locationLabel,
    nextPageToken: next < ranked.length ? String(next) : "",
    source: "OpenStreetMap"
  };
}

function foodieOsmRestaurants_(location, radiusKm) {
  const key = foodieHashKey_("osm", location.trim().toLowerCase() + ":" + radiusKm);
  const cache = CacheService.getScriptCache();
  const cached = cache.get(key);
  if (cached) return JSON.parse(cached);

  const center = foodieGeocode_(location);
  const radiusM = radiusKm * 1000;
  const query = "[out:json][timeout:15];(nwr(around:" + radiusM + "," + center.lat + "," + center.lon + ")[\"amenity\"~\"^(restaurant|fast_food|cafe|food_court|ice_cream)$\"][\"name\"];nwr(around:" + radiusM + "," + center.lat + "," + center.lon + ")[\"shop\"~\"^(bakery|deli|tea|confectionery)$\"][\"name\"];);out center tags;";
  let payload = null;
  for (let i = 0; i < FOODIE_OVERPASS_ENDPOINTS.length; i++) {
    const delay = foodieReserveRequestSlot_("FOODIE_OVERPASS_LAST_REQUEST", 1050, 5000);
    if (delay > 5000) throw new Error("搜尋服務目前繁忙，請稍後再試。");
    if (delay > 0) Utilities.sleep(delay);
    try {
      payload = foodieFetchJson_(FOODIE_OVERPASS_ENDPOINTS[i], {
        method: "post",
        contentType: "application/x-www-form-urlencoded",
        payload: "data=" + encodeURIComponent(query),
        headers: { "User-Agent": FOODIE_USER_AGENT },
        muteHttpExceptions: true
      });
      break;
    } catch (error) {
      if (i === FOODIE_OVERPASS_ENDPOINTS.length - 1) throw new Error("免費地圖搜尋端點目前忙碌，請稍後再搜尋。");
    }
  }
  if (!payload || !Array.isArray(payload.elements)) throw new Error("免費地圖搜尋回應格式不正確，請稍後再試。");

  const seen = {};
  const restaurants = [];
  payload.elements.forEach(function (element) {
    const tags = element.tags || {};
    const name = tags["name:zh"] || tags["name:zh-Hant"] || tags.name || tags.brand;
    if (!name) return;
    const point = element.center || element;
    if (point.lat === undefined || point.lon === undefined) return;
    const lat = Number(point.lat);
    const lon = Number(point.lon);
    const distance = foodieDistanceKm_(center.lat, center.lon, lat, lon);
    if (distance > radiusKm) return;
    const identity = String(name).toLowerCase() + ":" + lat.toFixed(5) + ":" + lon.toFixed(5);
    if (seen[identity]) return;
    seen[identity] = true;
    const rawCuisine = String(tags.cuisine || tags.food || "");
    const searchText = ["name", "name:zh", "name:zh-Hant", "name:ko", "name:en", "brand", "description", "cuisine", "food"]
      .map(function (field) { return tags[field] || ""; }).join(" ");
    const category = foodieCuisineLabel_(rawCuisine + " " + searchText);
    const district = tags["addr:suburb"] || tags["addr:district"] || tags["addr:city_district"] || tags["addr:city"] || location;
    const address = [tags["addr:street"], tags["addr:housenumber"]].filter(Boolean).join(" ");
    restaurants.push({
      id: String(element.type || "poi") + "/" + String(element.id || ""),
      name: String(name),
      cuisine: category.label,
      cuisineTags: rawCuisine.split(";").map(function (part) { return part.trim(); }).filter(Boolean),
      area: String(district),
      address: String(address),
      distance: Math.round(distance * 10) / 10,
      emoji: category.emoji,
      searchText: searchText,
      openingHours: String(tags.opening_hours || "")
    });
  });
  const result = { restaurants: restaurants, locationLabel: center.label };
  try { cache.put(key, JSON.stringify(result), 1800); } catch (error) { /* Large responses can skip cache. */ }
  return result;
}

function foodieGeocode_(location) {
  const match = location.match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/);
  if (match) {
    const lat = Number(match[1]);
    const lon = Number(match[2]);
    if (lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) return { lat: lat, lon: lon, label: "目前位置" };
    throw new Error("座標格式不正確，請輸入緯度、經度。");
  }
  const key = foodieHashKey_("geo", location.trim().toLowerCase());
  const cache = CacheService.getScriptCache();
  const cached = cache.get(key);
  if (cached) return JSON.parse(cached);

  const again = cache.get(key);
  if (again) return JSON.parse(again);
  const delay = foodieReserveRequestSlot_("FOODIE_GEOCODE_LAST_REQUEST", 1050, 5000);
  if (delay > 5000) throw new Error("地點定位服務目前繁忙，請稍後再試。");
  if (delay > 0) Utilities.sleep(delay);
  const url = "https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&accept-language=zh-TW&q=" + encodeURIComponent(location);
  const matches = foodieFetchJson_(url, { headers: { "User-Agent": FOODIE_USER_AGENT, "Accept-Language": "zh-TW" }, muteHttpExceptions: true });
  if (!Array.isArray(matches) || !matches.length) throw new Error("找不到這個地點。請試試「縣市＋行政區」或附近地標。");
  const result = { lat: Number(matches[0].lat), lon: Number(matches[0].lon), label: String(matches[0].display_name || location) };
  try { cache.put(key, JSON.stringify(result), 1800); } catch (error) { /* Ignore cache failures. */ }
  return result;
}

function foodieReserveRequestSlot_(propertyName, intervalMs, maxDelayMs) {
  const lock = LockService.getScriptLock();
  lock.waitLock(5000);
  let delay = 0;
  try {
    const props = PropertiesService.getScriptProperties();
    const now = Date.now();
    let previous = Number(props.getProperty(propertyName) || 0);
    if (!Number.isFinite(previous)) previous = 0;
    const reservedAt = Math.max(now, previous + intervalMs);
    delay = reservedAt - now;
    if (delay <= maxDelayMs) props.setProperty(propertyName, String(reservedAt));
  } finally {
    lock.releaseLock();
  }
  return delay;
}

function foodieFetchJson_(url, options) {
  const response = UrlFetchApp.fetch(url, options || { muteHttpExceptions: true });
  const status = response.getResponseCode();
  const text = response.getContentText();
  if (status < 200 || status >= 300) throw new Error("搜尋端點回應 HTTP " + status + ".");
  try { return JSON.parse(text); } catch (error) { throw new Error("搜尋端點回傳的資料格式不正確。"); }
}

function foodieDistanceKm_(lat1, lon1, lat2, lon2) {
  const radius = 6371;
  const toRad = function (value) { return value * Math.PI / 180; };
  const p1 = toRad(lat1);
  const p2 = toRad(lat2);
  const dlat = toRad(lat2 - lat1);
  const dlon = toRad(lon2 - lon1);
  const value = Math.sin(dlat / 2) * Math.sin(dlat / 2) + Math.cos(p1) * Math.cos(p2) * Math.sin(dlon / 2) * Math.sin(dlon / 2);
  return radius * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(Math.max(0, 1 - value)));
}

function foodieCuisineLabel_(raw) {
  const value = String(raw || "").toLowerCase().replace(/_/g, " ");
  const groups = [
    ["韓式", FOODIE_CUISINES["韓式"], "🍲"], ["日式", FOODIE_CUISINES["日式"], "🍱"],
    ["台式", FOODIE_CUISINES["台式"], "🍚"], ["義式", FOODIE_CUISINES["義式"], "🍝"],
    ["火鍋", FOODIE_CUISINES["火鍋"], "🍲"], ["素食", FOODIE_CUISINES["素食"], "🥗"],
    ["早午餐", FOODIE_CUISINES["早午餐"], "🥪"], ["燒肉", FOODIE_CUISINES["燒肉"], "🥩"],
    ["泰式", FOODIE_CUISINES["泰式"], "🍛"], ["中式", FOODIE_CUISINES["中式"], "🥟"]
  ];
  for (let i = 0; i < groups.length; i++) {
    if (groups[i][1].some(function (term) { return value.indexOf(String(term).toLowerCase()) >= 0; })) return { label: groups[i][0], emoji: groups[i][2] };
  }
  return { label: "餐廳", emoji: "🍽️" };
}

function foodieCuisineMatchCount_(restaurant, cuisines) {
  const searchable = foodieNormalize_(
    [restaurant.name, restaurant.cuisine, restaurant.searchText, (restaurant.cuisineTags || []).join(" ")].join(" ")
  );
  let matches = 0;
  cuisines.forEach(function (cuisine) {
    const wanted = foodieNormalize_(String(cuisine).replace(/料理|餐廳|美食/g, ""));
    if (!wanted || wanted === foodieNormalize_("不限")) return;
    let category = "";
    Object.keys(FOODIE_CUISINES).some(function (key) {
      const terms = [key].concat(FOODIE_CUISINES[key]).map(foodieNormalize_);
      if (terms.indexOf(wanted) >= 0) { category = key; return true; }
      return false;
    });
    const terms = category ? [category].concat(FOODIE_CUISINES[category]) : [wanted];
    if (terms.some(function (term) { return searchable.indexOf(foodieNormalize_(term)) >= 0; })) matches++;
  });
  return matches;
}

function foodieNormalize_(value) {
  return String(value || "").toLowerCase().replace(/[\s　·、，,。._-]/g, "");
}

function foodieHashKey_(prefix, value) {
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(value), Utilities.Charset.UTF_8);
  const hex = digest.map(function (byte) { return (byte + 256).toString(16).slice(-2); }).join("");
  return "foodie_" + prefix + "_" + hex;
}

function foodieClean_(value, limit) {
  return String(value || "").trim().slice(0, limit);
}

function foodieCleanList_(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 20).map(function (item) { return foodieClean_(item, 30); }).filter(Boolean);
}

function foodieMealPeriod_(value) {
  return ["早餐", "早午餐", "午餐", "晚餐", "宵夜"].indexOf(value) >= 0 ? value : "晚餐";
}
