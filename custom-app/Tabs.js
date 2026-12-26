// Spiceify Stats — tab components (concatenated after UI.js)

function OverviewTab(props) {
  const view = props.view;
  const state = props.state;
  const yearLabel = view.year === "all" ? "All time" : view.year;
  const hasActivity = view.plays > 0 || view.ms > 0;

  const kpis = [
    {
      label: "Counted plays",
      value: ssNum(view.plays),
      sub: view.avgPerActiveDay ? ssNum(view.avgPerActiveDay) + " per active day" : "keep listening"
    },
    {
      label: "Listening time",
      value: ssFmtMs(view.ms),
      sub: "includes partial listens"
    },
    {
      label: "Unique songs",
      value: ssNum(view.uniqueSongs),
      sub: view.plays ? Math.round((view.uniqueSongs / view.plays) * 100) + "% of counted plays" : "—",
      subTitle: view.plays ? view.uniqueSongs + " different songs across " + view.plays + " counted plays" : ""
    },
    {
      label: "Unique albums",
      value: ssNum(view.uniqueAlbums),
      sub: view.topAlbums[0] ? "top: " + view.topAlbums[0].name : "—"
    },
    {
      label: "Unique artists",
      value: ssNum(view.uniqueArtists),
      sub: view.topArtists[0] ? "top: " + view.topArtists[0].name : "—"
    },
    {
      label: "Active days",
      value: ssNum(view.activeDays),
      sub: view.firstDayLabel ? "first: " + view.firstDayLabel : "—"
    },
    {
      label: "Current streak",
      value: ssNum(view.currentStreak) + (view.currentStreak === 1 ? " day" : " days"),
      sub: "longest: " + view.longestStreak + " day" + (view.longestStreak === 1 ? "" : "s")
    },
    {
      label: "Best day",
      value: view.bestDay ? ssNum(view.bestDay.count) + " plays" : "—",
      sub: view.bestDay ? view.bestDay.label : "no counted plays yet"
    }
  ];

  const trackBars = view.topTracks.map((t) => ({
    key: t.key, name: t.name, sub: t.artist, count: t.count, cover: t.cover, uri: t.uri
  }));
  const albumBars = view.topAlbums.map((a) => ({
    key: a.key, name: a.name, sub: a.artist, count: a.count, cover: a.cover, uri: a.uri
  }));
  const artistBars = view.topArtists.map((a) => ({
    key: a.key, name: a.name, sub: "", count: a.count, cover: a.cover, uri: a.uri
  }));

  return h(
    "div",
    { className: "ss-tab-body" },
    hasActivity
      ? h(WrappedHero, {
          view,
          yearLabel,
          personality: props.personality,
          onCopy: props.onCopy,
          copied: props.copied,
          play: props.play
        })
      : h(EmptyState, { extActive: props.extActive }),
    h(
      "div",
      { className: "ss-kpi-grid" },
      kpis.map((k) => h(StatCard, { key: k.label, label: k.label, value: k.value, sub: k.sub, subTitle: k.subTitle, title: k.title }))
    ),
    hasActivity
      ? h(
          "div",
          { className: "ss-panel-grid" },
          h(BarList, { title: "Top songs", subtitle: yearLabel, items: trackBars, play: props.play, emptyText: "No counted songs yet." }),
          h(BarList, { title: "Top albums", subtitle: yearLabel, items: albumBars, play: props.play, emptyText: "No counted albums yet." }),
          h(BarList, { title: "Top artists", subtitle: yearLabel, items: artistBars, play: props.play, emptyText: "No counted artists yet." }),
          h(MonthlyChart, { series: view.monthlySeries }),
          h(HourChart, { hourly: view.hourly }),
          h(WeekdayChart, { weekday: view.weekday }),
          h(RecentList, { items: view.recent })
        )
      : null
  );
}

function SongsTab(props) {
  const view = props.view;
  const yearLabel = view.year === "all" ? "All time" : view.year;
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState("plays");
  const effSort = sort === "time" && view.isYear ? "plays" : sort;

  const rows = useMemo(() => {
    const q = String(query || "").trim().toLowerCase();
    const filtered = view.allTracks.filter((t) => {
      if (!q) return true;
      return (
        t.name.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q) ||
        t.album.toLowerCase().includes(q)
      );
    });
    const sorted = filtered.slice();
    if (effSort === "plays") sorted.sort((a, b) => b.count - a.count || b.lastPlayed - a.lastPlayed);
    else if (effSort === "time") sorted.sort((a, b) => (b.ms || 0) - (a.ms || 0) || b.count - a.count);
    else if (effSort === "recent") sorted.sort((a, b) => b.lastPlayed - a.lastPlayed || b.count - a.count);
    else if (effSort === "name") sorted.sort((a, b) => a.name.localeCompare(b.name));
    return sorted;
  }, [view, query, effSort]);

  return h(
    "div",
    { className: "ss-tab-body" },
    h(
      "div",
      { className: "ss-toolbar" },
      h("input", {
        className: "ss-input",
        type: "search",
        placeholder: "Search songs, artists, albums…",
        value: query,
        onChange: (e) => setQuery(e.target.value),
        "aria-label": "Search songs"
      }),
      h(
        "select",
        {
          className: "ss-select",
          value: effSort,
          onChange: (e) => setSort(e.target.value),
          "aria-label": "Sort songs"
        },
        h("option", { value: "plays" }, "Most played"),
        view.isYear
          ? null
          : h("option", { value: "time" }, "Most time listened (all-time)"),
        h("option", { value: "recent" }, "Recently played"),
        h("option", { value: "name" }, "Name A–Z")
      ),
      h("span", { className: "ss-toolbar-count" }, rows.length + " song" + (rows.length === 1 ? "" : "s") + " • " + yearLabel)
    ),
    rows.length
      ? h(
          "div",
          { className: "ss-table" },
          h(
            "div",
            { className: "ss-thead ss-grid-songs" },
            h("span", null, "#"),
            h("span", null, "Song"),
            h("span", { className: "ss-col-album" }, "Album"),
            h("span", { className: "ss-num" }, "Plays"),
            h("span", { className: "ss-num ss-col-time" }, "Time"),
            h("span", { className: "ss-col-recent" }, "Last played"),
            h("span", null, "")
          ),
          rows.map((t, idx) =>
            h(
              "div",
              { className: "ss-trow ss-grid-songs", key: t.key },
              h("span", { className: "ss-rank" }, idx + 1),
              h(
                "div",
                { className: "ss-cell-main" },
                h(Artwork, { cover: t.cover, name: t.name, className: "ss-art-sm" }),
                h(
                  "div",
                  { className: "ss-cell-text" },
                  h("div", { className: "ss-cell-name", title: t.name }, t.name),
                  h("div", { className: "ss-cell-sub", title: t.artist }, t.artist)
                )
              ),
              h("span", { className: "ss-cell-sub ss-col-album", title: t.album }, t.album),
              h("span", { className: "ss-num ss-plays" }, ssNum(t.count)),
              h("span", { className: "ss-num ss-col-time" }, t.ms != null ? ssFmtMs(t.ms) : "—"),
              h("span", { className: "ss-cell-sub ss-col-recent", title: t.lastPlayed ? ssFmtDate(t.lastPlayed) : "" }, ssFmtRelative(t.lastPlayed)),
              h(
                "button",
                {
                  className: "ss-icon-btn",
                  type: "button",
                  disabled: !t.uri,
                  title: t.uri ? "Play" : "Not playable",
                  "aria-label": "Play " + t.name,
                  onClick: () => t.uri && props.play(t.uri)
                },
                "▶"
              )
            )
          )
        )
      : h("div", { className: "ss-empty ss-empty-lg" }, query ? "No songs match your search." : "No counted plays in this period yet.")
  );
}

function AlbumsTab(props) {
  const view = props.view;
  const yearLabel = view.year === "all" ? "All time" : view.year;
  const albums = view.allAlbums;
  return h(
    "div",
    { className: "ss-tab-body" },
    h(
      "div",
      { className: "ss-toolbar" },
      h("span", { className: "ss-toolbar-count" }, albums.length + " album" + (albums.length === 1 ? "" : "s") + " with counted plays • " + yearLabel)
    ),
    albums.length
      ? h(
          "div",
          { className: "ss-album-grid" },
          albums.map((a) =>
            h(
              "div",
              { className: "ss-album-card", key: a.key },
              h(Artwork, { cover: a.cover, name: a.name, className: "ss-art-album" }),
              h("div", { className: "ss-album-name", title: a.name }, a.name),
              h("div", { className: "ss-album-artist", title: a.artist }, a.artist),
              h(
                "div",
                { className: "ss-album-meta" },
                h("span", { className: "ss-album-plays" }, ssNum(a.count) + " play" + (a.count === 1 ? "" : "s")),
                a.ms != null ? h("span", { className: "ss-album-ms" }, ssFmtMs(a.ms)) : null
              ),
              h(
                "div",
                { className: "ss-album-foot" },
                h("span", { className: "ss-cell-sub", title: a.lastPlayed ? ssFmtDate(a.lastPlayed) : "" }, "Last: " + ssFmtRelative(a.lastPlayed)),
                h(
                  "button",
                  {
                    className: "ss-icon-btn",
                    type: "button",
                    disabled: !a.uri,
                    title: a.uri ? "Play album" : "Not playable",
                    "aria-label": "Play " + a.name,
                    onClick: () => a.uri && props.play(a.uri)
                  },
                  "▶"
                )
              )
            )
          )
        )
      : h("div", { className: "ss-empty ss-empty-lg" }, "No counted album plays in this period yet.")
  );
}

function ArtistsTab(props) {
  const view = props.view;
  const yearLabel = view.year === "all" ? "All time" : view.year;
  const artists = view.allArtists;
  return h(
    "div",
    { className: "ss-tab-body" },
    h(
      "div",
      { className: "ss-toolbar" },
      h("span", { className: "ss-toolbar-count" }, artists.length + " artist" + (artists.length === 1 ? "" : "s") + " with counted plays • " + yearLabel)
    ),
    artists.length
      ? h(
          "div",
          { className: "ss-table" },
          h(
            "div",
            { className: "ss-thead ss-grid-artists" },
            h("span", null, "#"),
            h("span", null, "Artist"),
            h("span", { className: "ss-num" }, "Plays"),
            h("span", { className: "ss-num ss-col-time" }, "Time"),
            h("span", { className: "ss-col-recent" }, "Last played"),
            h("span", null, "")
          ),
          artists.map((a, idx) =>
            h(
              "div",
              { className: "ss-trow ss-grid-artists", key: a.key },
              h("span", { className: "ss-rank" }, idx + 1),
              h(
                "div",
                { className: "ss-cell-main" },
                h(Artwork, { cover: a.cover, name: a.name, className: "ss-art-sm" }),
                h(
                  "div",
                  { className: "ss-cell-text" },
                  h("div", { className: "ss-cell-name", title: a.name }, a.name),
                  h("div", { className: "ss-cell-sub" }, "Artist")
                )
              ),
              h("span", { className: "ss-num ss-plays" }, ssNum(a.count)),
              h("span", { className: "ss-num ss-col-time" }, a.ms != null ? ssFmtMs(a.ms) : "—"),
              h("span", { className: "ss-cell-sub ss-col-recent", title: a.lastPlayed ? ssFmtDate(a.lastPlayed) : "" }, ssFmtRelative(a.lastPlayed)),
              h(
                "button",
                {
                  className: "ss-icon-btn",
                  type: "button",
                  disabled: !a.uri,
                  title: a.uri ? "Play artist" : "Not playable",
                  "aria-label": "Play " + a.name,
                  onClick: () => a.uri && props.play(a.uri)
                },
                "▶"
              )
            )
          )
        )
      : h("div", { className: "ss-empty ss-empty-lg" }, "No counted artist plays in this period yet.")
  );
}

function DataTab(props) {
  const data = props.data;
  const rawSize = (() => {
    try {
      return JSON.stringify(data).length;
    } catch (e) {
      return 0;
    }
  })();
  const trackedSongs = Object.values(data.tracks || {}).filter((t) => Number(t && t.plays) > 0).length;
  const snapshot = [
    ["Counted plays", ssNum(data.totals.plays)],
    ["Time listened", ssFmtMs(data.totals.msListened)],
    ["Songs with counted plays", ssNum(trackedSongs)],
    ["Albums", ssNum(Object.keys(data.albums || {}).length)],
    ["Artists", ssNum(Object.keys(data.artists || {}).length)],
    ["Recent events stored", ssNum((data.recent || []).length)],
    ["Storage used", (rawSize / 1024).toFixed(1) + " KB"]
  ];

  return h(
    "div",
    { className: "ss-tab-body" },
    h(
      "div",
      { className: "ss-panel-grid ss-data-grid" },
      h(
        "div",
        { className: "ss-panel" },
        h("h3", { className: "ss-panel-title" }, "Backup & restore"),
        h(
          "p",
          { className: "ss-note" },
          "All stats live on this device in localStorage under ",
          h("code", null, SS_KEY),
          ". Export a JSON backup before reinstalling Spotify/Spicetify or moving to another computer."
        ),
        h(
          "div",
          { className: "ss-data-actions" },
          h("button", { className: "ss-btn ss-btn-primary", type: "button", onClick: props.onExport }, "⬇ Export JSON"),
          h("button", { className: "ss-btn", type: "button", onClick: props.onImportClick }, "⬆ Import JSON…"),
          h("input", {
            ref: props.fileInputRef,
            type: "file",
            accept: "application/json,.json",
            style: { display: "none" },
            onChange: props.onFileChange
          })
        ),
        props.message ? h("div", { className: "ss-message" }, props.message) : null
      ),
      h(
        "div",
        { className: "ss-panel" },
        h("h3", { className: "ss-panel-title" }, "Danger zone"),
        h("p", { className: "ss-note" }, "Reset wipes every counted play, album and artist statistic stored on this device. This cannot be undone."),
        h(
          "div",
          { className: "ss-data-actions" },
          h(
            "button",
            {
              className: "ss-btn ss-btn-danger",
              type: "button",
              onClick: () => {
                if (props.resetArmed) props.onReset();
                else props.setResetArmed(true);
              }
            },
            props.resetArmed ? "Click again to confirm reset" : "Reset all stats"
          ),
          props.resetArmed
            ? h("button", { className: "ss-btn ss-btn-ghost", type: "button", onClick: () => props.setResetArmed(false) }, "Cancel")
            : null
        )
      ),
      h(
        "div",
        { className: "ss-panel" },
        h("h3", { className: "ss-panel-title" }, "How counting works"),
        h(
          "ul",
          { className: "ss-rules" },
          h("li", null, "A listen counts when playback reaches 30 seconds — or 50% of the track for songs under a minute."),
          h("li", null, "Pauses don't count, but accumulated listening time is kept across pauses."),
          h("li", null, "Seeking forward doesn't count skipped time as listening."),
          h("li", null, "Repeat-one loops count once per pass."),
          h("li", null, "Tracks skipped after 3+ seconds are tracked separately as skips (not plays)."),
          h("li", null, "Only music tracks are counted: podcasts/episodes, ads and videos are ignored."),
          h("li", null, "Local files are counted too, using their local URI."),
          h("li", null, "No account, no server, no network requests — localStorage only.")
        )
      ),
      h(
        "div",
        { className: "ss-panel" },
        h("h3", { className: "ss-panel-title" }, "Storage snapshot"),
        h(
          "div",
          { className: "ss-snapshot" },
          snapshot.map(([label, value]) =>
            h("div", { className: "ss-snapshot-row", key: label }, h("span", null, label), h("strong", null, value))
          )
        ),
        h(
          "p",
          { className: "ss-note ss-mt" },
          props.extActive
            ? "Listener extension: active ✓ — new plays are being counted whenever Spotify plays music."
            : "Listener extension: not detected ✗ — enable spiceify-stats.js in Spicetify config and restart Spotify."
        )
      )
    )
  );
}
