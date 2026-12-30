use super::*;

impl Hands {
    pub(super) async fn describe(&self, id: &str, description: &str) -> Value {
        let revision = self.revision(&json!(id)).await;
        let url = format!("{}/papers/{id}/changes", self.api);
        let change = json!({"revision":revision["revision"],"action":"describe","description":description});
        response(self.client.post(url).json(&change), 200).await
    }
}

#[tokio::test]
async fn descriptions_belong_to_one_home_and_are_not_corrections() {
    let pool = database("descriptions").await;
    let guesses = serde_json::from_value::<Vec<_>>(json!([
        {"field":"summary","state":"found","value":"Service estimate","sure":0.5}
    ]))
    .unwrap();
    seed(&pool, "one", &[page(1, "Plumbing")], &guesses).await;
    sqlx::query("INSERT INTO home_papers(home,paper_id,name,media_type) VALUES('other',1,'two.pdf','application/pdf')")
        .execute(&pool)
        .await
        .unwrap();
    let screen = hands(&pool).await;
    let before = screen.get("papers/1").await;
    assert!(before.get("description").is_none());
    let write = |id, revision: &Value, text: &str| {
        screen
            .client
            .post(format!("{}/papers/{id}/changes", screen.api))
            .json(&json!({"revision":revision,"action":"describe","description":text}))
    };
    response(write(2, &before["revision"], "Not ours"), 404).await;
    response(write(1, &before["revision"], "\0"), 400).await;
    response(write(1, &before["revision"], &"a".repeat(20_001)), 400).await;
    let text = "**Sapphire**\n  Supply closet";
    let saved = screen.describe("1", text).await;
    response(write(1, &before["revision"], "Late"), 409).await;
    let after = screen.get("papers/1").await;
    assert_eq!(after["description"], text);
    assert_eq!(after["fields"], before["fields"]);
    assert_eq!(after["summary"], "Service estimate");
    let catalog = screen.get("catalog").await;
    assert!(catalog["papers"][0].get("description").is_none());
    assert_eq!(catalog["queue"], json!([{"id":"1","key":"summary"}]));
    let find = async |home| {
        search::find(&home_of(&pool, home), "sapphire", "2026-12-28".parse().unwrap())
            .await
            .unwrap()
    };
    assert_eq!(find("other").await["found"], json!([]));
    assert_eq!(
        find("test").await["found"],
        json!([{"id":"1","inDescription":true,"passages":[],"lines":[]}])
    );
    let combined = response(question(&screen.api, "plumbing sapphire"), 200).await;
    assert_eq!(combined["found"][0]["passages"][0]["page"], 1);
    let clear = screen.describe("1", "").await;
    assert!(screen.get("papers/1").await.get("description").is_none());
    assert_eq!(find("test").await["found"], json!([]));
    screen.undo(&saved, 409).await;
    screen.undo(&clear, 204).await;
    screen.undo(&clear, 204).await;
    assert_eq!(screen.get("papers/1").await["description"], text);
    let change = json!({"revision":screen.get("papers/1").await["revision"],"action":"correct",
        "key":"summary","value":"Plumbing estimate","place":null});
    response(
        screen
            .client
            .post(format!("{}/papers/1/changes", screen.api))
            .json(&change),
        200,
    )
    .await;
    let event = screen.describe("1", "Again").await;
    sqlx::raw_sql(
        "UPDATE readings SET finished_at=now();
         INSERT INTO readings(paper_id,reader,version,total,started_at,finished_at) VALUES(1,'test','2',1,now(),now());
         INSERT INTO pages(reading_id,number,text,layout) VALUES(2,1,'Estimate','{}');
         INSERT INTO taggings(reading_id,tagger,version,made_at) VALUES(2,'test','2',now());
         INSERT INTO guesses(tagging_id,field,state,value,sure) VALUES(2,'summary','found','New guess',1)",
    )
    .execute(&pool)
    .await
    .unwrap();
    let reread = screen.get("papers/1").await;
    assert_eq!(reread["description"], "Again");
    assert_eq!(reread["summary"], "Plumbing estimate");
    assert_eq!(reread["fields"]["summary"]["choices"][0]["value"], "New guess");
    screen.undo(&event, 204).await;
    assert_eq!(screen.get("papers/1").await["description"], text);
}

#[tokio::test]
async fn a_split_keeps_the_description_on_the_chosen_part_and_a_join_keeps_both() {
    let pool = database("described_parts").await;
    let screen = hands(&pool).await;
    seed(&pool, "one", &[page(1, "Front"), page(2, "Back")], &[]).await;
    screen.describe("1", "Second").await;
    screen
        .arrange(json!({"action":"split","paper":screen.revision(&json!("1")).await,"starts":[2],"keep":2}))
        .await;
    assert!(screen.get("papers/2").await.get("description").is_none());
    assert_eq!(screen.get("papers/3").await["description"], "Second");
    screen.describe("2", "First").await;
    let joined = screen
        .arrange(json!({"action":"join",
        "papers":[screen.revision(&json!("2")).await,screen.revision(&json!("3")).await],
        "order":[{"id":"3","page":1},{"id":"2","page":1}]}))
        .await;
    assert_eq!(screen.get("papers/4").await["description"], "First\n\nSecond");
    screen.undo(&joined, 204).await;
    assert_eq!(screen.get("papers/2").await["description"], "First");
    assert_eq!(screen.get("papers/3").await["description"], "Second");
}
