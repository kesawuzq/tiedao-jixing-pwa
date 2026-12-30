/**
 * JourneyEditor sheet:
 * - Add / Edit ticket with train code lookup trigger
 * - Station autocomplete & homonym pin picker
 * - Via stops add/remove/reorder
 * - Date precision (年月日 / 年月 / 年份) & approximate flag
 * - Collapsible Rolling Stock section
 * - Live routing preview with 1.1.0 anti-disconnect states:
 *   recommended / review / missing / disabled, bridge & alias hint pills,
 *   single-leg "选用", and header "⚡ 一键应用推荐（N 段）"
 */

import {
  PRECISION_VALUES,
  RailTime,
  Track,
  journeyFromUiDict,
  journeyProblem,
  newUuid,
  prepareJourney,
  stationKey,
} from "../models.js";
import { esc, svgIcon } from "./icons.js";
import { openRoutePickerSheet } from "./route_picker.js";
import { showToast } from "./shell.js";
import { queryRollingStock } from "../stock_client.js";

function parseClockInput(str) {
  if (!str || !str.includes(":")) return null;
  const [h, m] = str.split(":").map((x) => parseInt(x, 10));
  if (!Number.isFinite(h) || !Number.isFinite(m) || h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

function formatClockInput(min) {
  if (min == null) return "";
  return RailTime.clock(min);
}

export function openJourneyEditorSheet(app, initial = {}, isEditing = false) {
  const draft = prepareJourney({
    id: isEditing && initial.id ? initial.id : newUuid(),
    train: initial.train || "",
    kind: initial.kind ?? null,
    origin: initial.origin || { name: "", pin: null },
    destination: initial.destination || { name: "", pin: null },
    via: (initial.via || []).map((s) => ({ name: s.name || "", pin: s.pin || null })),
    travelDay: typeof initial.travelDay === "number" ? initial.travelDay : RailTime.todayStart(),
    precision: initial.precision || "年月日",
    approximate: Boolean(initial.approximate),
    departure: initial.departure ?? null,
    arrival: initial.arrival ?? null,
    arrivalDay: initial.arrivalDay ?? null,
    discontinued: Boolean(initial.discontinued),
    seat: initial.seat || "",
    fare: initial.fare || "",
    rideKm: initial.rideKm || "",
    memo: initial.memo || "",
    routeChoices: initial.routeChoices ? { ...initial.routeChoices } : {},
    scheduleStamp: initial.scheduleStamp ?? null,
    serviceOriginDay: initial.serviceOriginDay ?? null,
    stock: initial.stock ? { ...initial.stock } : null,
    savedTrack: initial.savedTrack || null,
  });

  let showStock = Boolean(draft.stock);
  let lastPreview = null;

  const entry = app.sheets.push({
    title: isEditing ? "编辑行程" : "新增行程",
    tall: true,
    leftBtn: { label: "取消", onClick: () => app.sheets.pop() },
    rightBtn: {
      label: "保存",
      onClick: async () => {
        const problem = journeyProblem(draft);
        if (problem) {
          showToast(problem);
          return;
        }
        try {
          const captured = app.routing ? app.routing.capture(draft) : draft;
          await app.saveTicket(captured);
          showToast(isEditing ? "已更新行程" : "已收藏行程");
          app.sheets.pop();
          app.focusTrip(captured);
        } catch (err) {
          showToast(err.message || "保存失败");
        }
      },
    },
    html: `<div id="editor-root" style="display:flex;flex-direction:column;gap:14px"></div>`,
    onMount: ({ body }) => {
      const root = body.querySelector("#editor-root");

      const attachStationAC = (fieldEl, getStop, setStop) => {
        const input = fieldEl.querySelector("input");
        const drop = document.createElement("div");
        drop.className = "ac-list hidden";
        fieldEl.appendChild(drop);

        const renderAC = () => {
          const q = input.value.trim();
          if (!q || !app.routing) {
            drop.classList.add("hidden");
            return;
          }
          const hits = app.routing.searchStations(q, 12);
          if (!hits.length) {
            drop.classList.add("hidden");
            return;
          }
          drop.innerHTML = hits
            .map(
              (st, idx) => `<button type="button" class="ac-item" data-idx="${idx}">
                <span><strong>${esc(st.name)}</strong></span>
                <span class="sub">${esc((st.lines || []).slice(0, 2).join(" / "))}</span>
              </button>`
            )
            .join("");
          drop.classList.remove("hidden");
          drop.querySelectorAll(".ac-item").forEach((btn) => {
            btn.addEventListener("mousedown", (e) => e.preventDefault());
            btn.addEventListener("click", () => {
              const st = hits[Number(btn.dataset.idx)];
              setStop({ name: st.name, pin: [st.x, st.y] });
              input.value = st.name;
              drop.classList.add("hidden");
              renderLegs();
            });
          });
        };

        input.addEventListener("input", () => {
          const prev = getStop();
          setStop({ name: input.value, pin: stationKey(input.value) === stationKey(prev.name) ? prev.pin : null });
          renderAC();
          scheduleLegs();
        });
        input.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === "Escape") {
            drop.classList.add("hidden");
          }
        });
        input.addEventListener("focus", renderAC);
        input.addEventListener("blur", () => setTimeout(() => drop.classList.add("hidden"), 120));
      };

      let legsTimer = null;
      const scheduleLegs = () => {
        clearTimeout(legsTimer);
        legsTimer = setTimeout(renderLegs, 160);
      };

      const renderLegs = () => {
        const box = root.querySelector("#ed-legs-box");
        if (!box) return;
        if (!app.routing || !draft.origin.name.trim() || !draft.destination.name.trim()) {
          box.innerHTML = `<div class="callout-sub">填写出发站和到达站后，将自动匹配实际乘坐线路。</div>`;
          return;
        }
        const curDraft = journeyFromUiDict({ ...draft, routeChoices: draft.routeChoices });
        lastPreview = app.routing.previewJourney(curDraft);
        const recBtn = root.querySelector("#btn-apply-all-rec");
        if (recBtn) {
          if (lastPreview.recommendedCount > 0) {
            recBtn.classList.remove("hidden");
            recBtn.innerHTML = `${svgIcon("bolt", 13)}<span>一键应用推荐（${lastPreview.recommendedCount} 段）</span>`;
          } else {
            recBtn.classList.add("hidden");
          }
        }
        const hdrCount = root.querySelector("#ed-legs-count");
        if (hdrCount) hdrCount.textContent = `${lastPreview.matchedLegs} / ${lastPreview.totalLegs} 段已匹配`;

        box.innerHTML = lastPreview.legs
          .map((lg, idx) => {
            const cls =
              lg.mode === "recommended"
                ? "status-recommended"
                : lg.mode === "review"
                  ? "status-review"
                  : lg.mode === "missing"
                    ? "status-missing"
                    : "";
            const badge =
              lg.mode === "auto"
                ? `<span class="leg-badge">自动匹配</span>`
                : lg.mode === "manual"
                  ? `<span class="leg-badge">已手选</span>`
                  : lg.mode === "disabled"
                    ? `<span class="leg-badge">暂不点亮</span>`
                    : lg.mode === "recommended"
                      ? `<span class="leg-badge rec">有跨线推荐</span>`
                      : lg.mode === "review"
                        ? `<span class="leg-badge review">需核对绕行</span>`
                        : `<span class="leg-badge missing">待处理</span>`;
            const desc = lg.selected
              ? `${esc(lg.selected.title)}（${lg.selected.km} km）`
              : lg.mode === "disabled"
                ? "已设为暂不点亮"
                : lg.mode === "recommended" && lg.recommended
                  ? `推荐：${esc(lg.recommended.title)}（${lg.recommended.km} km）`
                  : !lg.startResolved
                    ? `未定位「${esc(lg.startName)}」，可补选同名站或保留车票`
                    : !lg.endResolved
                      ? `未定位「${esc(lg.endName)}」，可补选同名站或保留车票`
                      : lg.hasSuggestions
                        ? "存在跨线/绕行候选，请点「选线」核对"
                        : "暂无可用轨道依据，保留车票不画直线";
            const pills = [];
            if (lg.bridgedOver?.length) pills.push(`<span class="hint-pill">已跨过未收录站：${esc(lg.bridgedOver.join("、"))}</span>`);
            if (lg.aliasedStart) pills.push(`<span class="hint-pill">${esc(lg.startName)} 按「${esc(lg.aliasedStart)}」定位</span>`);
            if (lg.aliasedEnd) pills.push(`<span class="hint-pill">${esc(lg.endName)} 按「${esc(lg.aliasedEnd)}」定位</span>`);

            return `<div class="leg-card ${cls}">
              <div class="leg-head">
                <span class="leg-pair">${esc(lg.startName)} → ${esc(lg.endName)}</span>
                ${badge}
              </div>
              <div class="leg-desc">${desc}</div>
              ${pills.length ? `<div class="hint-pills">${pills.join("")}</div>` : ""}
              <div class="callout-row" style="margin-top:2px">
                ${lg.mode === "recommended" && lg.recommended ? `<button type="button" class="btn-recommend" data-use-rec="${idx}">${svgIcon("bolt", 12)}<span>选用推荐</span></button>` : ""}
                <button type="button" class="btn-secondary sm" data-pick-leg="${idx}">选线 / 联络线</button>
              </div>
            </div>`;
          })
          .join("");

        box.querySelectorAll("[data-use-rec]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const lg = lastPreview.legs[Number(btn.dataset.useRec)];
            if (lg?.recommended) {
              draft.routeChoices = draft.routeChoices || {};
              draft.routeChoices[lg.key] = lg.recommended.id;
              renderLegs();
            }
          });
        });
        box.querySelectorAll("[data-pick-leg]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const idx = Number(btn.dataset.pickLeg);
            openRoutePickerSheet(app, draft, idx, (choiceKey) => {
              draft.routeChoices = draft.routeChoices || {};
              if (choiceKey === null) delete draft.routeChoices[lastPreview.legs[idx].key];
              else draft.routeChoices[lastPreview.legs[idx].key] = choiceKey;
              renderLegs();
            });
          });
        });
      };

      const renderForm = () => {
        const ymd = RailTime.toYmd(draft.travelDay);
        const arrYmd = draft.arrivalDay != null ? RailTime.toYmd(draft.arrivalDay) : ymd;
        const st = draft.stock || {};
        root.innerHTML = `
          <div class="card-group">
            <div class="field">
              <label>车次号（可输入如 K6、K842、G79 查询历代时刻）</label>
              <div class="field-inline">
                <input id="ed-train" type="text" placeholder="如 K926 / G79 / K842/K843" value="${esc(draft.train)}" autocapitalize="characters" />
                <button type="button" class="btn-glass" id="btn-ed-lookup">${svgIcon("search", 14)}<span>查询</span></button>
              </div>
            </div>
            <div class="form-grid">
              <div class="field">
                <label>列车类型</label>
                <select id="ed-kind">
                  <option value=""${draft.kind == null ? " selected" : ""}>自动判断</option>
                  <option value="1"${draft.kind === Track.HIGH_SPEED ? " selected" : ""}>高铁 / 动车</option>
                  <option value="0"${draft.kind === Track.CONVENTIONAL ? " selected" : ""}>普速</option>
                  <option value="2"${draft.kind === Track.INTERCITY ? " selected" : ""}>城际</option>
                </select>
              </div>
              <div class="field" style="justify-content:flex-end">
                <label class="toggle-row" style="min-height:40px;padding:0 8px;background:var(--paper);border-radius:12px">
                  <span>已停运</span>
                  <input type="checkbox" id="ed-disc"${draft.discontinued ? " checked" : ""} />
                </label>
              </div>
            </div>
          </div>

          <div class="card-group">
            <div class="section-label"><span>起终点与经停站</span><button type="button" class="btn-glass sm" id="btn-swap-od">${svgIcon("swap", 13)}<span>对调</span></button></div>
            <div class="field" id="ed-origin-wrap">
              <label>出发站</label>
              <input id="ed-origin" type="text" placeholder="输入出发站名" value="${esc(draft.origin.name)}" />
            </div>
            <div id="ed-via-list" style="display:flex;flex-direction:column;gap:8px">
              ${(draft.via || [])
                .map(
                  (v, i) => `<div class="via-row" data-via-idx="${i}">
                    <span class="idx">${i + 1}</span>
                    <div class="field"><input type="text" placeholder="经停站" value="${esc(v.name)}" data-via-inp="${i}" /></div>
                    <button type="button" class="glass-circle sm" data-via-del="${i}" aria-label="删除经停站">${svgIcon("x", 15)}</button>
                  </div>`
                )
                .join("")}
            </div>
            <button type="button" class="btn-secondary sm" id="btn-add-via" style="align-self:flex-start">${svgIcon("plus", 14)}<span>添加经停站</span></button>
            <div class="field" id="ed-dest-wrap">
              <label>到达站</label>
              <input id="ed-dest" type="text" placeholder="输入到达站名" value="${esc(draft.destination.name)}" />
            </div>
          </div>

          <div class="card-group">
            <div class="section-label"><span>日期与时刻（北京时间）</span></div>
            <div class="seg-ctrl" id="ed-precision">
              ${PRECISION_VALUES.map((p) => `<button type="button" class="${draft.precision === p ? "active" : ""}" data-prec="${p}">${p}</button>`).join("")}
            </div>
            <div class="form-grid">
              <div class="field">
                <label>乘车日期</label>
                <input id="ed-day" type="${draft.precision === "年月日" ? "date" : draft.precision === "年月" ? "month" : "number"}" value="${draft.precision === "年月日" ? ymd : draft.precision === "年月" ? ymd.slice(0, 7) : ymd.slice(0, 4)}" />
              </div>
              <div class="field" style="justify-content:flex-end">
                <label class="toggle-row" style="min-height:40px;padding:0 8px;background:var(--paper);border-radius:12px">
                  <span>大致时间</span>
                  <input type="checkbox" id="ed-approx"${draft.approximate ? " checked" : ""} />
                </label>
              </div>
              ${
                draft.precision === "年月日"
                  ? `<div class="field"><label>出发时刻</label><input id="ed-dep" type="time" value="${formatClockInput(draft.departure)}" /></div>
                     <div class="field"><label>到达时刻</label><input id="ed-arr" type="time" value="${formatClockInput(draft.arrival)}" /></div>
                     <div class="field full"><label>到达日期</label><input id="ed-arr-day" type="date" value="${arrYmd}" /></div>`
                  : ""
              }
            </div>
          </div>

          <div class="card-group">
            <div class="section-label">
              <span>实际乘坐线路 <span id="ed-legs-count" style="color:var(--navy);margin-left:6px"></span></span>
              <button type="button" class="btn-recommend hidden" id="btn-apply-all-rec"></button>
            </div>
            <div id="ed-legs-box" style="display:flex;flex-direction:column;gap:8px"></div>
          </div>

          <div class="card-group">
            <div class="section-label"><span>票面与备注</span></div>
            <div class="form-grid">
              <div class="field"><label>席位</label><input id="ed-seat" type="text" placeholder="如 二等座 05车06F" value="${esc(draft.seat)}" /></div>
              <div class="field"><label>票价（元）</label><input id="ed-fare" type="text" inputmode="decimal" placeholder="如 74.5" value="${esc(draft.fare)}" /></div>
              <div class="field"><label>里程（公里，可选）</label><input id="ed-km" type="text" inputmode="decimal" placeholder="留空按轨道估算" value="${esc(draft.rideKm)}" /></div>
              <div class="field full"><label>备注</label><textarea id="ed-memo" rows="2" placeholder="旅行回忆、换乘记录等">${esc(draft.memo)}</textarea></div>
            </div>
          </div>

          <div class="card-group">
            <button type="button" class="section-label" id="btn-toggle-stock" style="width:100%">
              <span>车辆资料（可选）</span>
              ${svgIcon(showStock ? "chevronUp" : "chevronDown", 16)}
            </button>
            ${
              showStock
                ? `<div class="form-grid">
                    <div class="field"><label>车型</label><input id="st-model" type="text" placeholder="如 CR400AF / 25T" value="${esc(st.model || "")}" /></div>
                    <div class="field"><label>车组号</label><input id="st-units" type="text" placeholder="如 2312" value="${esc(st.units || "")}" /></div>
                    <div class="field"><label>编组</label><input id="st-form" type="text" placeholder="如 8节/重联" value="${esc(st.formation || "")}" /></div>
                    <div class="field"><label>牵引机车</label><input id="st-loco" type="text" placeholder="如 SS8 / HXD3D" value="${esc(st.locomotive || "")}" /></div>
                    <div class="field"><label>担当</label><input id="st-op" type="text" value="${esc(st.operatorName || "")}" /></div>
                    <div class="field"><label>配属</label><input id="st-owner" type="text" value="${esc(st.owner || "")}" /></div>
                    <div class="field full"><button type="button" class="btn-secondary sm" id="btn-query-stock" style="align-self:flex-start">${svgIcon("search", 13)}<span>联网查车型与车组</span></button></div>
                  </div>`
                : ""
            }
          </div>
        `;

        // Bindings
        root.querySelector("#ed-train").addEventListener("input", (e) => {
          draft.train = e.target.value;
          scheduleLegs();
        });
        root.querySelector("#btn-ed-lookup").addEventListener("click", () => {
          app.openTrainFinder(draft.train, (picked) => {
            Object.assign(draft, picked);
            draft.id = isEditing && initial.id ? initial.id : draft.id;
            renderForm();
          });
        });
        root.querySelector("#ed-kind").addEventListener("change", (e) => {
          draft.kind = e.target.value === "" ? null : Number(e.target.value);
          renderLegs();
        });
        root.querySelector("#ed-disc").addEventListener("change", (e) => { draft.discontinued = e.target.checked; });
        root.querySelector("#btn-swap-od").addEventListener("click", () => {
          const tmp = draft.origin;
          draft.origin = draft.destination;
          draft.destination = tmp;
          draft.via.reverse();
          renderForm();
        });
        root.querySelector("#btn-add-via").addEventListener("click", () => {
          draft.via.push({ name: "", pin: null });
          renderForm();
        });
        root.querySelectorAll("[data-via-del]").forEach((btn) => {
          btn.addEventListener("click", () => {
            draft.via.splice(Number(btn.dataset.viaDel), 1);
            renderForm();
          });
        });
        attachStationAC(root.querySelector("#ed-origin-wrap"), () => draft.origin, (s) => { draft.origin = s; });
        attachStationAC(root.querySelector("#ed-dest-wrap"), () => draft.destination, (s) => { draft.destination = s; });
        root.querySelectorAll("[data-via-inp]").forEach((inp) => {
          const idx = Number(inp.dataset.viaInp);
          attachStationAC(inp.closest(".field"), () => draft.via[idx], (s) => { draft.via[idx] = s; });
        });
        root.querySelectorAll("[data-prec]").forEach((btn) => {
          btn.addEventListener("click", () => {
            draft.precision = btn.dataset.prec;
            renderForm();
          });
        });
        root.querySelector("#ed-day").addEventListener("change", (e) => {
          if (e.target.value) draft.travelDay = RailTime.parseYmd(e.target.value);
          renderLegs();
        });
        root.querySelector("#ed-approx").addEventListener("change", (e) => { draft.approximate = e.target.checked; });
        root.querySelector("#ed-dep")?.addEventListener("change", (e) => { draft.departure = parseClockInput(e.target.value); });
        root.querySelector("#ed-arr")?.addEventListener("change", (e) => { draft.arrival = parseClockInput(e.target.value); });
        root.querySelector("#ed-arr-day")?.addEventListener("change", (e) => {
          draft.arrivalDay = e.target.value ? RailTime.parseYmd(e.target.value) : null;
        });
        root.querySelector("#ed-seat").addEventListener("input", (e) => { draft.seat = e.target.value; });
        root.querySelector("#ed-fare").addEventListener("input", (e) => { draft.fare = e.target.value; });
        root.querySelector("#ed-km").addEventListener("input", (e) => { draft.rideKm = e.target.value; });
        root.querySelector("#ed-memo").addEventListener("input", (e) => { draft.memo = e.target.value; });
        root.querySelector("#btn-toggle-stock").addEventListener("click", () => {
          showStock = !showStock;
          renderForm();
        });
        const updStock = (k, val) => {
          draft.stock = draft.stock || { source: "手动填写" };
          draft.stock[k] = val;
        };
        root.querySelector("#st-model")?.addEventListener("input", (e) => updStock("model", e.target.value));
        root.querySelector("#st-units")?.addEventListener("input", (e) => updStock("units", e.target.value));
        root.querySelector("#st-form")?.addEventListener("input", (e) => updStock("formation", e.target.value));
        root.querySelector("#st-loco")?.addEventListener("input", (e) => updStock("locomotive", e.target.value));
        root.querySelector("#st-op")?.addEventListener("input", (e) => updStock("operatorName", e.target.value));
        root.querySelector("#st-owner")?.addEventListener("input", (e) => updStock("owner", e.target.value));
        root.querySelector("#btn-query-stock")?.addEventListener("click", async () => {
          try {
            showToast("正在查询车型…");
            const data = await queryRollingStock({
              code: draft.train,
              travelDay: draft.travelDay,
              origin: draft.origin?.name || "",
              terminal: draft.destination?.name || "",
              departure: draft.departure,
            });
            if (data?.stock) {
              draft.stock = { ...draft.stock, ...data.stock };
              showToast(`已填入：${data.stock.model || data.stock.units || "车型资料"}`);
              renderForm();
            } else {
              showToast("未查到当日记录，可手动填写");
            }
          } catch (err) {
            showToast(err.message || "查询失败，可手动填写");
          }
        });

        root.querySelector("#btn-apply-all-rec").addEventListener("click", () => {
          if (!lastPreview) return;
          draft.routeChoices = draft.routeChoices || {};
          let n = 0;
          for (const lg of lastPreview.legs) {
            if (lg.mode === "recommended" && lg.recommended) {
              draft.routeChoices[lg.key] = lg.recommended.id;
              n += 1;
            }
          }
          showToast(`已一键应用 ${n} 段跨线推荐`);
          renderLegs();
        });

        renderLegs();
      };

      renderForm();
    },
  });
  return entry;
}
