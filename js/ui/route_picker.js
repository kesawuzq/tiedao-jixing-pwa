/**
 * RoutePicker sheet: manual route selection, checkpoint connector search,
 * segmented "按线路分段选择" (including "经接轨点可达"), and live map preview.
 */

import { esc, svgIcon } from "./icons.js";

export function openRoutePickerSheet(app, draft, legIndex, onChoose) {
  const data = app.routing.getLegOptions(draft, legIndex);
  if (!data) return;

  let tab = "options"; // options | checkpoints | segments
  let cpQuery = "";
  let prefixKey = null;

  app.sheets.push({
    title: `${data.startName} → ${data.endName}`,
    tall: true,
    onClose: () => {
      app.map.setPreview(null);
    },
    html: `<div style="display:flex;flex-direction:column;gap:12px" id="rp-root"></div>`,
    onMount: ({ body }) => {
      const root = body.querySelector("#rp-root");

      const choose = (key) => {
        app.map.setPreview(null);
        app.sheets.pop();
        onChoose(key);
      };

      const previewOnMap = (polys, label) => {
        app.map.setPreview(polys, label, "#7137E8", true);
      };

      const render = () => {
        let content = "";
        if (tab === "options") {
          const allOpts = [...data.options, ...data.suggestions];
          content = `
            <div class="callout-row">
              <button type="button" class="btn-secondary sm" id="rp-auto">恢复自动</button>
              <button type="button" class="btn-danger sm" id="rp-none" style="padding:6px 11px;font-size:12.5px">暂不点亮</button>
            </div>
            ${
              data.bridgedOver?.length || data.aliasedStart || data.aliasedEnd
                ? `<div class="hint-pills">
                    ${data.bridgedOver?.length ? `<span class="hint-pill">已跨过未收录站：${esc(data.bridgedOver.join("、"))}</span>` : ""}
                    ${data.aliasedStart ? `<span class="hint-pill">${esc(data.startName)} 按「${esc(data.aliasedStart)}」定位</span>` : ""}
                    ${data.aliasedEnd ? `<span class="hint-pill">${esc(data.endName)} 按「${esc(data.aliasedEnd)}」定位</span>` : ""}
                  </div>`
                : ""
            }
            <div class="card-group flush">
              ${
                allOpts.length
                  ? allOpts
                      .map(
                        (o, idx) => `<div class="list-row" style="flex-direction:column;align-items:stretch;gap:6px">
                          <div style="display:flex;align-items:center;gap:8px">
                            <div class="main">
                              <div class="title">${esc(o.title)}</div>
                              <div class="sub">${esc(o.summary || "")} · ${o.km} km${o.needsReview ? " · 绕行待核" : ""}${o.mixedCategory ? " · 跨类别" : ""}</div>
                            </div>
                            ${o.preferred ? `<span class="badge">推荐</span>` : ""}
                          </div>
                          <div class="callout-row">
                            <button type="button" class="btn-secondary sm" data-prev-opt="${idx}">预览</button>
                            <button type="button" class="btn-primary sm" data-use-opt="${idx}">使用这条走向</button>
                          </div>
                        </div>`
                      )
                      .join("")
                  : `<div class="callout-sub" style="padding:16px">暂无直达或跨线候选，可尝试「经由/联络线」或「分段选线」。</div>`
              }
            </div>
          `;
        } else if (tab === "checkpoints") {
          const cp = app.routing.getCheckpoints(draft, legIndex, cpQuery, prefixKey);
          content = `
            <div class="search-capsule">
              ${svgIcon("search", 16)}
              <input id="rp-cp-q" type="search" placeholder="搜索联络线、线路或经由站" value="${esc(cpQuery)}" />
            </div>
            ${cp.prefixSummary ? `<div class="callout-sub">当前已选前缀：${esc(cp.prefixSummary)} <button type="button" id="rp-cp-reset" class="btn-secondary sm">重置</button></div>` : ""}
            <div class="card-group flush">
              ${
                cp.items.length
                  ? cp.items
                      .map(
                        (it, idx) => `<div class="list-row" style="flex-direction:column;align-items:stretch;gap:6px">
                          <div style="display:flex;align-items:center;gap:8px">
                            <div class="main">
                              <div class="title">${esc(it.title)}</div>
                              <div class="sub">${esc(it.summary)} · ${it.km} km</div>
                            </div>
                            <span class="badge">${esc(it.category)}</span>
                          </div>
                          <div class="callout-row">
                            <button type="button" class="btn-secondary sm" data-cp-prev="${idx}">预览</button>
                            <button type="button" class="btn-secondary sm" data-cp-chain="${idx}">继续选下一处</button>
                            <button type="button" class="btn-primary sm" data-cp-use="${idx}">使用</button>
                          </div>
                        </div>`
                      )
                      .join("")
                  : `<div class="callout-sub" style="padding:16px">没有匹配的联络线或经由站。</div>`
              }
            </div>
          `;
        } else {
          if (data.startID == null) {
            content = `<div class="callout-sub">出发站未在底图定位，无法分段选线。</div>`;
          } else {
            const seg = app.routing.getSegments(data.startID, data.startID, data.endID, prefixKey);
            content = `
              <div class="callout-sub">当前位置：<strong>${esc(seg.nodeName)}</strong>${prefixKey ? ` <button type="button" class="btn-secondary sm" id="rp-seg-reset">回到起点</button>` : ""}</div>
              ${
                seg.linkedRuns.length
                  ? `<div class="section-label"><span>经接轨点可达</span><span>${seg.linkedRuns.length}</span></div>
                     <div class="card-group flush">
                       ${seg.linkedRuns
                         .map(
                           (r, idx) => `<div class="list-row">
                             <div class="main">
                               <div class="title">${esc(r.endName)}${r.isTarget ? " · 终点" : ""}</div>
                               <div class="sub">${esc(r.lineNames)} · ${r.km} km</div>
                             </div>
                             <button type="button" class="btn-primary sm" data-lk-use="${idx}">${r.isTarget ? "完成" : "选到此处"}</button>
                           </div>`
                         )
                         .join("")}
                     </div>`
                  : ""
              }
              ${seg.lineGroups
                .map(
                  (g, gi) => `<div class="section-label"><span>${esc(g.title)}</span><span>${g.runs.length}</span></div>
                    <div class="card-group flush">
                      ${g.runs
                        .slice(0, 20)
                        .map(
                          (r, ri) => `<div class="list-row">
                            <div class="main">
                              <div class="title">${esc(r.endName)}${r.isTarget ? " · 终点" : ""}</div>
                              <div class="sub">${r.km} km</div>
                            </div>
                            <button type="button" class="btn-secondary sm" data-seg-g="${gi}" data-seg-r="${ri}">${r.isTarget ? "完成" : "接至此"}</button>
                          </div>`
                        )
                        .join("")}
                    </div>`
                )
                .join("")}
            `;
          }
        }

        root.innerHTML = `
          <div class="seg-ctrl">
            <button type="button" class="${tab === "options" ? "active" : ""}" data-rpt="options">候选走向</button>
            <button type="button" class="${tab === "checkpoints" ? "active" : ""}" data-rpt="checkpoints">经由/联络线</button>
            <button type="button" class="${tab === "segments" ? "active" : ""}" data-rpt="segments">分段选线</button>
          </div>
          ${content}
        `;

        root.querySelectorAll("[data-rpt]").forEach((b) => {
          b.addEventListener("click", () => {
            tab = b.dataset.rpt;
            render();
          });
        });
        root.querySelector("#rp-auto")?.addEventListener("click", () => choose(null));
        root.querySelector("#rp-none")?.addEventListener("click", () => choose("none"));

        if (tab === "options") {
          const allOpts = [...data.options, ...data.suggestions];
          root.querySelectorAll("[data-prev-opt]").forEach((b) => {
            b.addEventListener("click", () => {
              const o = allOpts[Number(b.dataset.prevOpt)];
              previewOnMap(o.polylines, o.title);
            });
          });
          root.querySelectorAll("[data-use-opt]").forEach((b) => {
            b.addEventListener("click", () => choose(allOpts[Number(b.dataset.useOpt)].id));
          });
        } else if (tab === "checkpoints") {
          const cp = app.routing.getCheckpoints(draft, legIndex, cpQuery, prefixKey);
          const qInp = root.querySelector("#rp-cp-q");
          qInp?.addEventListener("input", (e) => {
            cpQuery = e.target.value;
            const pos = e.target.selectionStart;
            render();
            const n = root.querySelector("#rp-cp-q");
            if (n) {
              n.focus();
              n.setSelectionRange(pos, pos);
            }
          });
          root.querySelector("#rp-cp-reset")?.addEventListener("click", () => {
            prefixKey = null;
            render();
          });
          root.querySelectorAll("[data-cp-prev]").forEach((b) => {
            b.addEventListener("click", () => {
              const it = cp.items[Number(b.dataset.cpPrev)];
              previewOnMap(it.polylines, it.title);
            });
          });
          root.querySelectorAll("[data-cp-chain]").forEach((b) => {
            b.addEventListener("click", () => {
              prefixKey = cp.items[Number(b.dataset.cpChain)].prefixKey;
              render();
            });
          });
          root.querySelectorAll("[data-cp-use]").forEach((b) => {
            b.addEventListener("click", () => choose(cp.items[Number(b.dataset.cpUse)].fullKey));
          });
        } else if (data.startID != null) {
          const seg = app.routing.getSegments(data.startID, data.startID, data.endID, prefixKey);
          root.querySelector("#rp-seg-reset")?.addEventListener("click", () => {
            prefixKey = null;
            render();
          });
          root.querySelectorAll("[data-lk-use]").forEach((b) => {
            b.addEventListener("click", () => {
              const r = seg.linkedRuns[Number(b.dataset.lkUse)];
              if (r.isTarget) choose(r.key);
              else {
                prefixKey = r.key;
                previewOnMap(r.polylines, r.summary);
                render();
              }
            });
          });
          root.querySelectorAll("[data-seg-g]").forEach((b) => {
            b.addEventListener("click", () => {
              const r = seg.lineGroups[Number(b.dataset.segG)].runs[Number(b.dataset.segR)];
              if (r.isTarget) choose(r.key);
              else {
                prefixKey = r.key;
                previewOnMap(r.polylines, r.summary);
                render();
              }
            });
          });
        }
      };

      render();
    },
  });
}
