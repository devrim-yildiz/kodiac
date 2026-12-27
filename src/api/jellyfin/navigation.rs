//! Stable virtual Movies/Series views, show/season IDs, filtering, ordering and pagination.

use crate::{
    AppState,
    auth::User,
    db::MediaItem,
    error::{AppError, Result},
};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
/// Stable identifier of the virtual Movies library view.
pub const MOVIES: &str = "00000000000000000000000000000001";
/// Stable identifier of the virtual Series library view.
pub const SERIES: &str = "00000000000000000000000000000002";
/// Stable identifier of the mixed Anime library view.
pub const ANIME: &str = "00000000000000000000000000000003";
/// Derive a stable virtual series identifier from its name.
pub fn series_id(name: &str) -> String {
    format!("{:x}", Sha256::digest(format!("series:{name}").as_bytes()))[..32].into()
}
/// Derive a stable virtual season identifier from series name and season number.
pub fn season_id(name: &str, season: i64) -> String {
    format!(
        "{:x}",
        Sha256::digest(format!("season:{name}:{season}").as_bytes())
    )[..32]
        .into()
}
/// Identifier of a genre or person. Clients accept nothing but a GUID.
pub fn name_id(name: &str) -> String {
    format!("{:x}", Sha256::digest(format!("name:{name}").as_bytes()))[..32].into()
}
/// Return the Movies and Series virtual root views.
pub fn views(state: &AppState) -> Value {
    let rows:Vec<_>=[(MOVIES,"Movies","movies"),(SERIES,"Series","tvshows"),(ANIME,"Anime","")].into_iter().map(|(id,name,kind)|json!({"Id":id,"Name":name,"ServerId":*state.server_id,"Type":"CollectionFolder","IsFolder":true,"CollectionType":kind,"ImageTags":{},"UserData":{"PlaybackPositionTicks":0,"Played":false,"IsFavorite":false}})).collect();
    json!({"Items":rows,"TotalRecordCount":3,"StartIndex":0})
}
/// Jellyfin navigation filters using PascalCase query parameter names.
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "PascalCase")]
pub struct ItemQuery {
    /// Zero-based first record offset.
    pub start_index: Option<i64>,
    /// Maximum records requested, clamped by the handler.
    pub limit: Option<i64>,
    /// Optional Jellyfin title search text.
    pub search_term: Option<String>,
    /// Comma-separated Jellyfin item types.
    pub include_item_types: Option<String>,
    /// Folder, show or season to browse.
    pub parent_id: Option<String>,
    /// Requested Jellyfin sort fields.
    pub sort_by: Option<String>,
    /// Ascending or descending navigation order.
    pub sort_order: Option<String>,
    /// Whether to include nested items where supported.
    pub recursive: Option<bool>,
    /// Optional season identifier.
    pub season_id: Option<String>,
    /// Season number; zero denotes specials.
    pub season: Option<i64>,
    /// Optional account identifier; access is checked against the session.
    pub user_id: Option<String>,
    /// Comma-separated item identifiers; other records are left out.
    pub ids: Option<String>,
    /// Comma-separated Jellyfin item types to leave out.
    pub exclude_item_types: Option<String>,
    /// `IsPlayed`, `IsUnplayed`, `IsResumable`, `IsFavorite`, comma-separated.
    pub filters: Option<String>,
    /// Watched state filter.
    pub is_played: Option<bool>,
    /// Personal list filter.
    pub is_favorite: Option<bool>,
    /// Genre names separated by `|`.
    pub genres: Option<String>,
    /// Genre identifiers separated by `,` or `|`; a genre name works too.
    pub genre_ids: Option<String>,
    /// Person identifiers separated by `,`.
    pub person_ids: Option<String>,
    /// Comma-separated production years.
    pub years: Option<String>,
    /// First letters of the title.
    pub name_starts_with: Option<String>,
    /// Series filter of the next-up endpoint.
    pub series_id: Option<String>,
    /// Internal `entries` keys to return in exactly this order.
    #[serde(skip)]
    pub entries: Option<Vec<String>>,
}
/// Internal entry keys for native movie, episode and show ids, in order.
pub async fn native_entries(state: &AppState, ids: &[String]) -> Result<Vec<String>> {
    let ids = json!(ids).to_string();
    Ok(sqlx::query_scalar("SELECT CASE WHEN EXISTS(SELECT 1 FROM media_items i WHERE i.id=j.value AND i.available=1) THEN 'file:'||j.value ELSE (SELECT 'series:'||COALESCE(i.series_name,'Unknown series') FROM seasons se JOIN episodes e ON e.season_id=se.id JOIN media_items i ON i.id=e.id AND i.available=1 WHERE se.show_id=j.value LIMIT 1) END k FROM json_each(?) j WHERE k IS NOT NULL ORDER BY j.key")
        .bind(ids).fetch_all(&state.pool).await?)
}
/// Internal entry keys for identifiers a client sent; unknown ones drop out.
async fn client_entries(state: &AppState, ids: &str) -> Result<Vec<String>> {
    let mut entries = Vec::new();
    for id in ids.split([',', '|']).filter(|s| !s.is_empty()).take(200) {
        let direct = native_entries(state, &[id.to_owned()]).await?;
        if !direct.is_empty() {
            entries.extend(direct);
            continue;
        }
        match folder_key(state, id).await {
            Ok((name, None)) => entries.push(format!("series:{name}")),
            Ok((name, Some(season))) => entries.push(format!("season:{name}:{season}")),
            Err(AppError::NotFound) => {}
            Err(e) => return Err(e),
        }
    }
    Ok(entries)
}
async fn folder_key(state: &AppState, id: &str) -> Result<(String, Option<i64>)> {
    let keys: Vec<(String, i64)> = sqlx::query_as("SELECT DISTINCT COALESCE(series_name,'Unknown series'),COALESCE(season,-1) FROM media_items WHERE available=1 AND kind='episode'")
        .fetch_all(&state.pool).await?;
    for (name, season) in keys {
        if series_id(&name) == id {
            return Ok((name, None));
        }
        if season_id(&name, season) == id {
            return Ok((name, Some(season)));
        }
    }
    Err(AppError::NotFound)
}
/// Resolve a virtual folder without loading unrelated media or stream metadata.
pub async fn representative(state: &AppState, id: &str) -> Result<MediaItem> {
    let (name, season) = folder_key(state, id).await?;
    sqlx::query_as("SELECT * FROM media_items WHERE available=1 AND kind='episode' AND COALESCE(series_name,'Unknown series')=? AND (? IS NULL OR COALESCE(season,-1)=?) ORDER BY season,episode,title,id LIMIT 1")
        .bind(name).bind(season).bind(season).fetch_optional(&state.pool).await?.ok_or(AppError::NotFound)
}
fn folder(item: &MediaItem, state: &AppState, season: bool) -> Value {
    let name = item.series_name.as_deref().unwrap_or("Unknown series");
    let n = item.season.unwrap_or(-1);
    json!({"Id":if season {season_id(name,n)} else {series_id(name)},"Name":if season {if n == -1 { "Unknown season".into() } else if n == 0 { "Specials".into() } else {format!("Season {n}")}} else {name.into()},"ServerId":*state.server_id,"Type":if season {"Season"} else {"Series"},"IsFolder":true,"Overview":if season {""} else {&item.plot},"IndexNumber":if season && n >= 0 {Some(n)} else {None},"ParentId":if season {series_id(name)} else {SERIES.into()},"SeriesId":series_id(name),"SeriesName":name,"ImageTags":if item.poster_path.is_some(){json!({"Primary":item.id})}else{json!({})},"BackdropImageTags":if item.backdrop_path.is_some(){json!([item.id])}else{json!([])},"UserData":{"PlaybackPositionTicks":0,"Played":false,"IsFavorite":false}})
}
/// Describe a virtual root, series or season folder.
pub async fn get_folder(state: &AppState, id: &str) -> Result<Value> {
    if id == MOVIES || id == SERIES || id == ANIME {
        return Ok(views(state)["Items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["Id"] == id)
            .unwrap()
            .clone());
    }
    let item = representative(state, id).await?;
    Ok(folder(
        &item,
        state,
        series_id(item.series_name.as_deref().unwrap_or("Unknown series")) != id,
    ))
}
/// List virtual folders or source items using the supported Jellyfin navigation filters.
pub async fn list(
    state: &AppState,
    user: &User,
    mut q: ItemQuery,
) -> Result<super::dto::ItemsResponse> {
    if q.user_id.as_ref().is_some_and(|id| id != &user.id) {
        return Err(AppError::NotFound);
    }
    let parent = q.season_id.as_deref().or(q.parent_id.as_deref());
    let mut kind = None;
    let mut library = None;
    let mut name = None;
    let mut parent_season = None;
    let mut parent_series = false;
    if let Some(id) = parent {
        match id {
            MOVIES => kind = Some("movie"),
            SERIES => kind = Some("episode"),
            ANIME => {}
            _ => {
                if sqlx::query_scalar::<_, bool>(
                    "SELECT EXISTS(SELECT 1 FROM libraries WHERE id=?)",
                )
                .bind(id)
                .fetch_one(&state.pool)
                .await?
                {
                    library = Some(id);
                } else {
                    let (series, season) = folder_key(state, id).await?;
                    name = Some(series);
                    parent_season = season;
                    parent_series = season.is_none();
                    kind = Some("episode");
                }
            }
        }
    }
    if q.genres.is_none()
        && let Some(ids) = q.genre_ids.as_ref().filter(|ids| !ids.is_empty())
    {
        let known = super::extra::genre_names(state).await?;
        let names: Vec<_> = ids
            .split(['|', ','])
            .map(|id| known.iter().find(|n| name_id(n) == id).map_or(id, |n| n))
            .collect();
        q.genres = Some(names.join("|"));
    }
    if let Some(ids) = q.person_ids.as_ref().filter(|ids| !ids.is_empty()) {
        let mut names = Vec::new();
        for id in ids.split([',', '|']).take(20) {
            names.extend(super::extra::person_name(state, id).await?);
        }
        let titles: Vec<String> = sqlx::query_scalar("SELECT DISTINCT COALESCE(se.show_id,ip.item_id) FROM item_people ip LEFT JOIN episodes e ON e.id=ip.item_id LEFT JOIN seasons se ON se.id=e.season_id WHERE ip.name IN(SELECT value FROM json_each(?))")
            .bind(json!(names).to_string())
            .fetch_all(&state.pool)
            .await?;
        q.entries = Some(native_entries(state, &titles).await?);
    }
    let wanted = match (&q.entries, &q.ids) {
        (Some(entries), _) => Some(entries.clone()),
        (None, Some(ids)) if !ids.is_empty() => Some(client_entries(state, ids).await?),
        _ => None,
    };
    let excluded: Vec<_> = q
        .exclude_item_types
        .as_deref()
        .unwrap_or("")
        .split(',')
        .collect();
    let types: Vec<_> = q
        .include_item_types
        .as_deref()
        .unwrap_or("")
        .split(',')
        .filter(|s| !s.is_empty())
        .collect();
    let defaults = types.is_empty();
    let recursive = q.recursive == Some(true);
    let movies = types.contains(&"Movie") || defaults;
    let episodes = types.contains(&"Episode")
        || (defaults
            && ((parent != Some(SERIES) && parent != Some(ANIME) && !parent_series) || recursive));
    let series = types.contains(&"Series")
        || (defaults && matches!(parent, Some(SERIES) | Some(ANIME)) && !recursive);
    let seasons = types.contains(&"Season") || (defaults && parent_series && !recursive);
    let any = wanted.is_some() && defaults;
    let movies = (movies || any) && !excluded.contains(&"Movie");
    let episodes = (episodes || any) && !excluded.contains(&"Episode");
    let series = (series || any) && !excluded.contains(&"Series");
    let seasons = (seasons || any) && !excluded.contains(&"Season");
    let mut entries = Vec::new();
    if movies || episodes {
        let predicate = match (movies, episodes) {
            (true, true) => "1",
            (true, false) => "kind='movie'",
            _ => "kind='episode'",
        };
        entries.push(format!("SELECT 'file:'||id AS entry_id,id AS media_id,CASE WHEN kind='movie' THEN 'Movie' ELSE 'Episode' END AS item_type,title AS name,year AS production_year,CAST(COALESCE(episode_label,episode) AS REAL) AS index_number,season AS parent_index_number,runtime_seconds AS runtime,added_at AS created,rating,genres,favorite,position,played_at,completed AS played,1-completed AS unplayed,1 AS children FROM filtered WHERE {predicate}"));
    }
    let group = |partition: &str| {
        format!(
            "FROM (SELECT *,row_number() OVER(PARTITION BY {partition} ORDER BY season,episode,title,id) AS rank,max(added_at) OVER w AS created,round(avg(rating) OVER w,1) AS best,max(played_at) OVER w AS last,min(completed) OVER w AS played,sum(1-completed) OVER w AS unplayed,count(*) OVER w AS children FROM filtered WHERE kind='episode' WINDOW w AS (PARTITION BY {partition})) WHERE rank=1"
        )
    };
    if series {
        entries.push(format!("SELECT 'series:'||COALESCE(series_name,'Unknown series'),id,'Series',COALESCE(series_name,'Unknown series'),year,NULL,NULL,NULL,created,best,genres,favorite,0,last,played,unplayed,children {}", group("COALESCE(series_name,'Unknown series')")));
    }
    if seasons {
        entries.push(format!("SELECT 'season:'||COALESCE(series_name,'Unknown series')||':'||COALESCE(season,-1),id,'Season','Season '||COALESCE(season,-1),year,COALESCE(season,-1),NULL,NULL,created,best,genres,0,0,last,played,unplayed,children {}", group("COALESCE(series_name,'Unknown series'),COALESCE(season,-1)")));
    }
    let offset = q.start_index.unwrap_or(0).max(0);
    if entries.is_empty() {
        return Ok(super::dto::ItemsResponse {
            items: vec![],
            total_record_count: 0,
            start_index: offset,
        });
    }
    let anime_filter = if parent == Some(ANIME) {
        "AND i.is_anime=1"
    } else {
        ""
    };
    let cte = format!(
        "WITH filtered AS (SELECT i.id,i.kind,i.title,COALESCE(i.year,s.year) AS year,i.runtime_seconds,i.series_name,i.season,i.episode,i.episode_label,i.added_at,i.rating,COALESCE(m.genres_json,s.genres_json,'[]') AS genres,COALESCE(h.position_ticks,0) AS position,COALESCE(h.completed,0) AS completed,h.updated_at AS played_at,pt.listed_at IS NOT NULL AS favorite FROM media_items i LEFT JOIN movies m ON m.id=i.id LEFT JOIN episodes e ON e.id=i.id LEFT JOIN seasons se ON se.id=e.season_id LEFT JOIN shows s ON s.id=se.show_id LEFT JOIN playback_history h ON h.media_item_id=i.id AND h.profile_id=(SELECT id FROM profiles WHERE user_id=?9 AND is_default=1) LEFT JOIN profile_titles pt ON pt.title_id=COALESCE(s.id,i.id) AND pt.profile_id=(SELECT id FROM profiles WHERE user_id=?9 AND is_default=1) WHERE i.available=1 {anime_filter} AND (?1 IS NULL OR i.kind=?1) AND (?2 IS NULL OR i.library_id=?2) AND (?3 IS NULL OR COALESCE(i.series_name,'Unknown series')=?3) AND (?4 IS NULL OR COALESCE(i.season,-1)=?4) AND (?5 IS NULL OR i.season=?5)),entries(entry_id,media_id,item_type,name,production_year,index_number,parent_index_number,runtime,created,rating,genres,favorite,position,played_at,played,unplayed,children) AS ({})",
        entries.join(" UNION ALL ")
    );
    // Search only compact names in Rust to preserve Unicode matching; page full records in SQLite.
    let search_ids = if let Some(search) = q.search_term.as_ref().filter(|s| !s.is_empty()) {
        let names: Vec<(String, String)> =
            sqlx::query_as(&format!("{cte} SELECT entry_id,name FROM entries"))
                .bind(kind)
                .bind(library)
                .bind(name.as_deref())
                .bind(parent_season)
                .bind(q.season)
                .bind(None::<String>)
                .bind(None::<i64>)
                .bind(None::<i64>)
                .bind(&user.id)
                .fetch_all(&state.pool)
                .await?;
        let search = search.to_lowercase();
        let ids: Vec<_> = names
            .into_iter()
            .filter(|(_, name)| name.to_lowercase().contains(&search))
            .map(|(id, _)| id)
            .collect();
        Some(serde_json::to_string(&ids).map_err(|e| AppError::Internal(e.into()))?)
    } else {
        None
    };
    let mut filter = String::from(
        "FROM entries WHERE (?6 IS NULL OR entry_id IN(SELECT value FROM json_each(?6))) AND (?10 IS NULL OR entry_id IN(SELECT value FROM json_each(?10))) AND (?11 IS NULL OR EXISTS(SELECT 1 FROM json_each(genres) g JOIN json_each(?11) w ON w.value=json_extract(g.value,'$.name'))) AND (?12 IS NULL OR production_year IN(SELECT CAST(value AS INTEGER) FROM json_each(?12))) AND (?13 IS NULL OR lower(name) LIKE lower(?13)||'%')",
    );
    let flags: Vec<_> = q.filters.as_deref().unwrap_or("").split(',').collect();
    if flags.contains(&"IsPlayed") || q.is_played == Some(true) {
        filter.push_str(" AND played=1");
    }
    if flags.contains(&"IsUnplayed") || q.is_played == Some(false) {
        filter.push_str(" AND played=0");
    }
    if flags.contains(&"IsResumable") {
        filter.push_str(" AND position>0 AND played=0");
    }
    if flags.contains(&"IsFavorite") || q.is_favorite == Some(true) {
        filter.push_str(" AND favorite=1");
    }
    let split = |v: &Option<String>, by: &[char]| {
        v.as_deref()
            .filter(|v| !v.is_empty())
            .map(|v| json!(v.split(by).collect::<Vec<_>>()).to_string())
    };
    let genres = split(&q.genres, &['|']);
    let years = split(&q.years, &[',']);
    let starts = q.name_starts_with.as_ref().filter(|s| !s.is_empty());
    let wanted = wanted.map(|w| json!(w).to_string());
    let total: i64 = sqlx::query_scalar(&format!("{cte} SELECT count(*) {filter}"))
        .bind(kind)
        .bind(library)
        .bind(name.as_deref())
        .bind(parent_season)
        .bind(q.season)
        .bind(search_ids.as_deref())
        .bind(None::<i64>)
        .bind(None::<i64>)
        .bind(&user.id)
        .bind(wanted.as_deref())
        .bind(genres.as_deref())
        .bind(years.as_deref())
        .bind(starts)
        .fetch_one(&state.pool)
        .await?;
    let directions: Vec<_> = q.sort_order.as_deref().unwrap_or("").split(',').collect();
    let mut order: Vec<String> = Vec::new();
    if wanted.is_some() && q.sort_by.is_none() {
        order.push("(SELECT key FROM json_each(?10) WHERE value=entry_id)".into());
    }
    for (n, field) in q
        .sort_by
        .as_deref()
        .unwrap_or("SortName")
        .split(',')
        .enumerate()
    {
        let column = match field {
            "ProductionYear" | "PremiereDate" => "production_year",
            "IndexNumber" => "index_number",
            "ParentIndexNumber" => "parent_index_number",
            "Runtime" => "runtime",
            "DateCreated" | "DateLastContentAdded" => "created",
            "CommunityRating" | "CriticRating" => "rating",
            "DatePlayed" | "SeriesDatePlayed" => "played_at",
            "Random" => "random()",
            _ => "name COLLATE jellyfin_name",
        };
        let descending = directions.get(n).or(directions.last()) == Some(&"Descending");
        order.push(format!(
            "{column} {}",
            if descending { "DESC" } else { "ASC" }
        ));
    }
    let order = order.join(",");
    type Row = (
        String,
        String,
        String,
        bool,
        bool,
        i64,
        i64,
        i64,
        i64,
        Option<f64>,
    );
    let page: Vec<Row> = sqlx::query_as(&format!(
        "{cte} SELECT media_id,item_type,genres,favorite,played,position,unplayed,children,created,rating {filter} ORDER BY {order},entry_id LIMIT ?7 OFFSET ?8"
    ))
    .bind(kind)
    .bind(library)
    .bind(name.as_deref())
    .bind(parent_season)
    .bind(q.season)
    .bind(search_ids.as_deref())
    .bind(q.limit.unwrap_or(100).clamp(0, 1000))
    .bind(offset)
    .bind(&user.id)
    .bind(wanted.as_deref())
    .bind(genres.as_deref())
    .bind(years.as_deref())
    .bind(starts)
    .fetch_all(&state.pool)
    .await?;
    let ids = serde_json::to_string(&page.iter().map(|row| &row.0).collect::<Vec<_>>())
        .map_err(|e| AppError::Internal(e.into()))?;
    let rows: Vec<MediaItem> = sqlx::query_as(
        "SELECT * FROM media_items WHERE available=1 AND id IN(SELECT value FROM json_each(?))",
    )
    .bind(&ids)
    .fetch_all(&state.pool)
    .await?;
    let rows: HashMap<_, _> = rows
        .into_iter()
        .map(|item| (item.id.clone(), item))
        .collect();
    let items = page
        .into_iter()
        .filter_map(
            |(id, ty, genres, favorite, played, position, unplayed, children, created, rating)| {
                let item = rows.get(&id)?;
                let mut value = match ty.as_str() {
                    "Series" => folder(item, state, false),
                    "Season" => folder(item, state, true),
                    _ => super::dto::item(item, &state.server_id, position, played),
                };
                super::dto::enrich(&mut value, item, &genres, created, rating);
                value["UserData"]["IsFavorite"] = json!(favorite);
                value["UserData"]["Played"] = json!(played);
                if value["IsFolder"] == true {
                    value["UserData"]["UnplayedItemCount"] = json!(unplayed);
                    value["UserData"]["Key"] = value["Id"].clone();
                    value["ChildCount"] = json!(children);
                    value["RecursiveItemCount"] = json!(children);
                }
                Some(value)
            },
        )
        .collect::<Vec<_>>();
    let mut items = items;
    super::extra::add_logos(state, &mut items).await?;
    Ok(super::dto::ItemsResponse {
        items,
        total_record_count: total,
        start_index: offset,
    })
}
