use super::*;

async fn seed(store: &Store, name: &str, fields: &[(Field, &str, f32)]) -> i64 {
    let id = store.take_in(name).await.unwrap();
    sqlx::query("INSERT INTO home_papers(home,paper_id,name,media_type) VALUES('test',$1,'a.pdf','application/pdf')")
        .bind(id)
        .execute(&store.pool())
        .await
        .unwrap();
    let now = store.now().await.unwrap();
    let read = made_up(&World::default(), "file:1", 1..=1);
    let reading = store.add_pages(id, None, &read, now).await.unwrap().unwrap();
    let guess = |&(field, value, sure): &(Field, &str, f32)| Guess {
        field,
        sure,
        ..title(value)
    };
    let tagged = Tagged {
        by: about("prior", 1),
        guesses: fields.iter().map(guess).collect(),
        retry: false,
        bill: None,
        paystub: None,
        choices: vec![],
    };
    store.add_guesses(reading, &tagged, now).await.unwrap();
    id
}

async fn senders(store: &Store) -> Vec<String> {
    sqlx::query_scalar("SELECT value FROM effective_fields WHERE field='sender' ORDER BY filing_id")
        .fetch_all(&store.pool())
        .await
        .unwrap()
}

#[tokio::test]
async fn known_names_come_from_the_other_papers_of_the_same_home() {
    let store = Store::open(&database().await).await.unwrap();
    Queue::open(store.pool()).await.unwrap();
    let sender = |value| (Field::Sender, value, 0.9);
    let first = seed(&store, "1", &[sender("Elm LLC"), (Field::Kind, "Bill", 0.9)]).await;
    seed(&store, "2", &[sender("Elm LLC"), (Field::Kind, "Letter", 0.9)]).await;
    seed(
        &store,
        "3",
        &[(Field::Sender, "E1m", 0.5), (Field::Model, "ZP410", 0.9)],
    )
    .await;
    let last = seed(&store, "4", &[(Field::Sender, "Oak", 0.5)]).await;
    store
        .correct(last, "test", "sender", Some("Oak Bank"), None)
        .await
        .unwrap();
    let known = store.known_for(first).await.unwrap();
    let names: Vec<_> = known.iter().map(|k| (k.name.as_str(), k.papers, k.confirmed)).collect();
    assert_eq!(
        names,
        [("ZP410", 1, false), ("Elm LLC", 1, false), ("Oak Bank", 1, true)]
    );
    assert_eq!(known[1].kinds, ["Letter"]);
    // Another home has the same file, and must not see these names in its guesses.
    sqlx::query("INSERT INTO home_papers(home,paper_id,name,media_type) VALUES('other',$1,'a.pdf','application/pdf')")
        .bind(first)
        .execute(&store.pool())
        .await
        .unwrap();
    assert!(store.known_for(first).await.unwrap().is_empty());
}

#[tokio::test]
async fn a_doubtful_name_is_offered_with_the_other_one() {
    let store = Store::open(&database().await).await.unwrap();
    Queue::open(store.pool()).await.unwrap();
    let id = seed(&store, "1", &[(Field::Sender, "Weston", 0.9)]).await;
    let reading = store.reading(id, true).await.unwrap().unwrap().id;
    let mut tagged = Tagged {
        by: about("haiku", 1),
        guesses: vec![Guess {
            field: Field::Sender,
            sure: 0.5,
            ..title("Weston")
        }],
        retry: false,
        bill: None,
        paystub: None,
        choices: vec![(Field::Sender, "Westin".into())],
    };
    for other in ["Westin", "Westen"] {
        tagged.choices[0].1 = other.into();
        let now = store.now().await.unwrap();
        store.add_guesses(reading, &tagged, now).await.unwrap();
        let card = crate::api::tests::detail_of(&store.pool(), "test", id).await;
        assert_eq!(card["unsure"], json!(["sender"]));
        assert_eq!(
            card["fields"]["sender"]["choices"],
            json!([{"value":other,"place":null}])
        );
    }
}

#[tokio::test]
async fn names_can_be_previewed_joined_and_previewed_again() {
    let store = Store::open(&database().await).await.unwrap();
    Queue::open(store.pool()).await.unwrap();
    let sender = |value| (Field::Sender, value, 0.9);
    for (i, name) in [
        "Elm LLC",
        "Elm, LLC",
        "Elm LLC",
        "ELM L.L.C.",
        "Elm, LLC",
        "E1m LLC",
        "Elm Inc.",
    ]
    .into_iter()
    .enumerate()
    {
        seed(
            &store,
            &i.to_string(),
            &[sender(name), (Field::Title, "Saved title", 0.9)],
        )
        .await;
    }
    store
        .correct(5, "test", "sender", Some("Elm, L.L.C."), None)
        .await
        .unwrap();
    store.correct(1, "test", "sender", Some("Elm LLC"), None).await.unwrap();
    store.correct(3, "test", "sender", Some("Elm LLC"), None).await.unwrap();
    sqlx::raw_sql(
        "INSERT INTO arranged_tagging(filing_id,finished_at) VALUES(4,now());
         INSERT INTO arranged_guesses(filing_id,field,state,value,sure) VALUES(4,'sender','found','ELM L.L.C.',0.9)",
    )
    .execute(&store.pool())
    .await
    .unwrap();
    let before = senders(&store).await;
    let preview = store.check_names(None, false).await.unwrap();
    let join = |from: &str, papers: &[i64]| crate::records::names::Join {
        field: Field::Sender,
        from: from.into(),
        to: "Elm LLC".into(),
        papers: papers.into(),
        kept: 0,
    };
    assert_eq!(preview.joins, [join("ELM L.L.C.", &[4]), join("Elm, LLC", &[2])]);
    assert_eq!(
        preview.alike,
        [(Field::Sender, ("E1m LLC".into(), 1), ("Elm LLC".into(), 5))]
    );
    assert_eq!(senders(&store).await, before);
    assert_eq!(store.check_names(None, true).await.unwrap(), preview);
    assert!(store.check_names(None, false).await.unwrap().joins.is_empty());
    let joined = [
        "Elm LLC",
        "Elm LLC",
        "Elm LLC",
        "Elm LLC",
        "Elm, L.L.C.",
        "E1m LLC",
        "Elm Inc.",
    ];
    assert_eq!(senders(&store).await, joined);
    let one = Some((Field::Sender, "E1m LLC", "Elm LLC"));
    assert_eq!(
        store.check_names(one, true).await.unwrap().joins,
        [join("E1m LLC", &[6])]
    );
    assert_eq!(senders(&store).await[5], "Elm LLC");
    // Nobody has this one, so it is no name to join to.
    let none = Some((Field::Sender, "Elm Inc.", "Elm Incorporated"));
    assert!(store.check_names(none, true).await.unwrap().joins.is_empty());
    // The one that was split has no title of its own.
    let titles: i64 =
        sqlx::query_scalar("SELECT count(*) FROM effective_fields WHERE field='title' AND value='Saved title'")
            .fetch_one(&store.pool())
            .await
            .unwrap();
    assert_eq!(titles, 6);
}
