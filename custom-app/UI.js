// Spiceify Stats — presentational components (concatenated after index.js)

function Artwork(props) {
  const letter = String(props.name || "?").trim().charAt(0).toUpperCase() || "?";
  return h(
    "div",
    { className: "ss-art " + (props.className || ""), "aria-hidden": "true" },
    h("span", { className: "ss-art-letter" }, letter),
    props.cover
      ? h("img", {
          className: "ss-art-img",
          src: props.cover,
          alt: "",
          loading: "lazy",
          draggable: false,
          onError: (e) => {
            e.currentTarget.style.display = "none";
          }
        })
      : null
  );
}

function StatCard(props) {
  return h(
    "div",
    { className: "ss-kpi" },
    h("div", { className: "ss-kpi-label" }, props.label),
    h("div", { className: "ss-kpi-value", title: props.title || undefined }, props.value),
    props.sub ? h("div", { className: "ss-kpi-sub", title: props.subTitle || undefined }, props.sub) : null
  );
}

function BarList(props) {
  const items = props.items || [];
  const max = items.length ? Math.max(1, ...items.map((x) => Number(x.count) || 0)) : 1;
  return h(
    "div",
    { className: "ss-panel" },
    h(
      "div",
      { className: "ss-panel-head" },
      h("h3", { className: "ss-panel-title" }, props.title),
      props.subtitle ? h("span", { className: "ss-panel-sub" }, props.subtitle) : null
    ),
    items.length
      ? h(
          "div",
          { className: "ss-bar-list" },
          items.map((it, idx) => {
            const count = Number(it.count) || 0;
            const pct = Math.max(4, Math.round((count / max) * 100));
            return h(
              "div",
              { className: "ss-bar-row", key: it.key || idx },
              h("span", { className: "ss-bar-rank" }, String(idx + 1)),
              h(Artwork, { cover: it.cover, name: it.name, className: "ss-art-sm" }),
              h(
                "div",
                { className: "ss-bar-main" },
                h(
                  "div",
                  { className: "ss-bar-head" },
                  h(
                    "span",
                    { className: "ss-bar-name" },
                    h("span", { className: "ss-bar-title", title: it.name }, it.name),
                    it.sub ? h("span", { className: "ss-bar-sub", title: it.sub }, it.sub) : null
                  ),
                  h("span", { className: "ss-bar-count" }, it.countLabel || ssNum(count) + " plays")
                ),
                h(
                  "div",
                  { className: "ss-bar-track" },
                  h("div", { className: "ss-bar-fill", style: { width: pct + "%" } })
                )
              ),
              props.play && it.uri
                ? h(
                    "button",
                    {
                      className: "ss-icon-btn",
                      type: "button",
                      title: "Play",
                      "aria-label": "Play " + it.name,
                      onClick: () => props.play(it.uri)
                    },
                    "▶"
                  )
                : null
            );
          })
        )
      : h("div", { className: "ss-empty" }, props.emptyText || "No data yet.")
  );
}

function MonthlyChart(props) {
  const series = props.series || [];
  const hasData = series.some((m) => m.count > 0);
  const max = hasData ? Math.max(1, ...series.map((m) => m.count)) : 1;
  return h(
    "div",
    { className: "ss-panel" },
    h(
      "div",
      { className: "ss-panel-head" },
      h("h3", { className: "ss-panel-title" }, "Monthly activity"),
      h("span", { className: "ss-panel-sub" }, "counted plays")
    ),
    hasData
      ? h(
          "div",
          { className: "ss-month-chart" },
          series.map((m) =>
            h(
              "div",
              {
                className: "ss-month-col",
                key: m.key,
                title: m.full + " — " + m.count + " play" + (m.count === 1 ? "" : "s")
              },
              h("div", { className: "ss-month-val" }, m.count ? ssNum(m.count) : ""),
              h(
                "div",
                { className: "ss-month-bar-wrap" },
                h("div", {
                  className: "ss-month-bar" + (m.count ? "" : " is-zero"),
                  style: { height: m.count ? Math.max(4, Math.round((m.count / max) * 100)) + "%" : "0%" }
                })
              ),
              h("div", { className: "ss-month-label" }, m.label)
            )
          )
        )
      : h("div", { className: "ss-empty" }, "No plays in this period yet.")
  );
}

function HourChart(props) {
  const arr = (props.hourly || []).map((v) => Number(v) || 0);
  const total = arr.reduce((a, b) => a + b, 0);
  const max = Math.max(1, ...arr);
  let peak = 0;
  for (let i = 1; i < arr.length; i++) if (arr[i] > arr[peak]) peak = i;
  return h(
    "div",
    { className: "ss-panel" },
    h(
      "div",
      { className: "ss-panel-head" },
      h("h3", { className: "ss-panel-title" }, "Listening by hour"),
      h("span", { className: "ss-panel-sub" }, total ? "peak " + ssPad2(peak) + ":00" : "no data")
    ),
    total
      ? h(
          "div",
          null,
          h(
            "div",
            { className: "ss-hour-chart" },
            arr.map((count, hr) =>
              h(
                "div",
                {
                  className: "ss-hour-col",
                  key: hr,
                  title: ssPad2(hr) + ":00 — " + count + " play" + (count === 1 ? "" : "s")
                },
                h("div", {
                  className: "ss-hour-bar" + (count ? "" : " is-zero"),
                  style: { height: count ? Math.max(4, Math.round((count / max) * 100)) + "%" : "2px" }
                })
              )
            )
          ),
          h(
            "div",
            { className: "ss-hour-labels" },
            h("span", null, "12am"),
            h("span", null, "6am"),
            h("span", null, "12pm"),
            h("span", null, "6pm"),
            h("span", null, "11pm")
          )
        )
      : h("div", { className: "ss-empty" }, "Listen to a few songs to see your daily rhythm.")
  );
}

function WeekdayChart(props) {
  const arr = (props.weekday || []).map((v) => Number(v) || 0);
  const total = arr.reduce((a, b) => a + b, 0);
  const max = Math.max(1, ...arr);
  return h(
    "div",
    { className: "ss-panel" },
    h(
      "div",
      { className: "ss-panel-head" },
      h("h3", { className: "ss-panel-title" }, "Day of the week"),
      h("span", { className: "ss-panel-sub" }, "counted plays")
    ),
    total
      ? h(
          "div",
          { className: "ss-weekday-list" },
          arr.map((count, i) =>
            h(
              "div",
              {
                className: "ss-weekday-row",
                key: i,
                title: SS_WEEKDAYS[i] + " — " + count + " play" + (count === 1 ? "" : "s")
              },
              h("span", { className: "ss-weekday-name" }, SS_WEEKDAYS[i]),
              h(
                "div",
                { className: "ss-bar-track ss-weekday-track" },
                h("div", { className: "ss-bar-fill", style: { width: Math.max(2, Math.round((count / max) * 100)) + "%" } })
              ),
              h("span", { className: "ss-weekday-count" }, ssNum(count))
            )
          )
        )
      : h("div", { className: "ss-empty" }, "No plays yet.")
  );
}

function RecentList(props) {
  const items = props.items || [];
  return h(
    "div",
    { className: "ss-panel" },
    h(
      "div",
      { className: "ss-panel-head" },
      h("h3", { className: "ss-panel-title" }, "Recent counted listens"),
      h("span", { className: "ss-panel-sub" }, "newest first")
    ),
    items.length
      ? h(
          "div",
          { className: "ss-recent-list" },
          items.map((it, idx) =>
            h(
              "div",
              { className: "ss-recent-row", key: (it.t || 0) + "-" + idx },
              h(Artwork, { cover: it.cover, name: it.name, className: "ss-art-sm" }),
              h(
                "div",
                { className: "ss-recent-info" },
                h("div", { className: "ss-recent-name", title: it.name }, it.name),
                h("div", { className: "ss-recent-sub", title: it.artist + (it.album ? " • " + it.album : "") },
                  it.artist + (it.album ? " • " + it.album : ""))
              ),
              h("div", { className: "ss-recent-time", title: it.t ? ssFmtDate(it.t) : "" }, it.t ? ssFmtRelative(it.t) : "")
            )
          )
        )
      : h("div", { className: "ss-empty" }, "Nothing counted yet — press play!")
  );
}

function WrappedHero(props) {
  const view = props.view;
  const topTrack = view.topTracks[0];
  const topAlbum = view.topAlbums[0];
  return h(
    "section",
    { className: "ss-hero" },
    h("div", { className: "ss-hero-glow", "aria-hidden": "true" }),
    h(
      "div",
      { className: "ss-hero-content" },
      h("div", { className: "ss-hero-eyebrow" }, "Spiceify Wrapped • " + props.yearLabel),
      h("h2", { className: "ss-hero-title" }, props.personality.emoji + " " + props.personality.title),
      h("p", { className: "ss-hero-blurb" }, props.personality.blurb),
      h(
        "div",
        { className: "ss-hero-stats" },
        h(
          "div",
          { className: "ss-hero-stat" },
          h("span", { className: "ss-hero-stat-label" }, "Counted plays"),
          h("strong", { className: "ss-hero-stat-value" }, ssNum(view.plays))
        ),
        h(
          "div",
          { className: "ss-hero-stat" },
          h("span", { className: "ss-hero-stat-label" }, "Time listened"),
          h("strong", { className: "ss-hero-stat-value" }, ssFmtMs(view.ms))
        ),
        h(
          "div",
          { className: "ss-hero-stat" },
          h("span", { className: "ss-hero-stat-label" }, "Top song"),
          h("strong", { className: "ss-hero-stat-value ss-truncate", title: topTrack ? topTrack.name : "" }, topTrack ? topTrack.name : "—"),
          topTrack ? h("span", { className: "ss-hero-stat-sub" }, topTrack.artist + " • " + topTrack.count + " plays") : null
        ),
        h(
          "div",
          { className: "ss-hero-stat" },
          h("span", { className: "ss-hero-stat-label" }, "Top album"),
          h("strong", { className: "ss-hero-stat-value ss-truncate", title: topAlbum ? topAlbum.name : "" }, topAlbum ? topAlbum.name : "—"),
          topAlbum ? h("span", { className: "ss-hero-stat-sub" }, topAlbum.artist + " • " + topAlbum.count + " plays") : null
        )
      ),
      h(
        "div",
        { className: "ss-hero-actions" },
        h(
          "button",
          { className: "ss-btn ss-btn-light", type: "button", onClick: props.onCopy },
          props.copied ? "✓ Copied!" : "Copy Wrapped summary"
        ),
        topTrack && topTrack.uri
          ? h(
              "button",
              { className: "ss-btn ss-btn-ghost-light", type: "button", onClick: () => props.play(topTrack.uri) },
              "▶ Play top song"
            )
          : null
      )
    )
  );
}

function EmptyState(props) {
  return h(
    "div",
    { className: "ss-empty-state" },
    h("div", { className: "ss-empty-emoji", "aria-hidden": "true" }, "🎧"),
    h("h2", { className: "ss-empty-title" }, "Your listening story starts with one song"),
    h(
      "p",
      { className: "ss-empty-text" },
      "Spiceify Stats counts a listen once you have played a track for at least 30 seconds (or half the track for songs under a minute)."
    ),
    h(
      "ul",
      { className: "ss-empty-list" },
      h("li", null, "Play music in Spotify — the background listener counts automatically."),
      h("li", null, "Skips, pauses and seeks follow Spotify-style rules, so skipped tracks don't inflate your counts."),
      h("li", null, "Come back anytime: stats update live and never leave this device.")
    ),
    !props.extActive
      ? h(
          "p",
          { className: "ss-empty-warn" },
          "⚠ The Spiceify Stats listener extension isn't active right now. Enable it with: spicetify config extensions spiceify-stats.js && spicetify apply"
        )
      : null
  );
}
