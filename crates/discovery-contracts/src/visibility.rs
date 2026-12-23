//! Local projection of attributed turns. No stored state or transport types.

pub enum Line<'a> {
    Player(&'a str),
    Narrator(&'a str),
    Observer,
    Other,
    Data,
}

fn titles(text: &str) -> impl Iterator<Item = &str> {
    [
        ('«', '»'),
        ('“', '”'),
        ('"', '"'),
        ('「', '」'),
        ('『', '』'),
    ]
    .into_iter()
    .flat_map(move |(open, close)| {
        let mut rest = text;
        std::iter::from_fn(move || {
            let (title, after) = rest.split_once(open)?.1.split_once(close)?;
            rest = after;
            Some(title.trim())
        })
    })
    .filter(|s| !s.is_empty() && s.len() <= 128 && !s.contains(['\n', '!', '?']))
}

/// Require a whole title in both messages. A word from a quoted line of
/// dialogue or a fragment of a longer name is not enough.
pub fn shared_title(action: &str, narration: &str) -> bool {
    let names: Vec<_> = titles(action).take(8).collect();
    titles(narration)
        .take(8)
        .any(|title| names.contains(&title))
}

/// A speaker change alone is ordinary group dialogue. Separate a visit when
/// the player and narrator both identify the destination and another actor
/// responds. Keep the observer's own turns, including silent appearances.
/// The caller decides whether the last turn is still being answered.
pub fn visible_lines(lines: &[Line<'_>], name: &str, answering: bool) -> Vec<bool> {
    use Line::*;
    let name = name.trim().to_lowercase();
    let mut visible = vec![true; lines.len()];
    let mut present = true;
    let mut seen = false;
    let mut start = 0;
    while start < lines.len() {
        let end = (start + 1..lines.len())
            .find(|&i| matches!(lines[i], Player(_)))
            .unwrap_or(lines.len());
        let turn = &lines[start..end];
        let participates = turn.iter().any(|line| match line {
            Observer => true,
            Narrator(text) => !name.is_empty() && text.to_lowercase().contains(&name),
            _ => false,
        });
        if participates {
            seen = true;
            present = true;
        } else if seen
            && let Player(action) = turn[0]
            && turn.iter().any(|line| matches!(line, Other))
            && turn
                .iter()
                .any(|line| matches!(line, Narrator(text) if shared_title(action, text)))
        {
            present = false;
        }
        if !present && !(answering && end == lines.len()) {
            for i in start..end {
                visible[i] = matches!(lines[i], Data);
            }
        }
        start = end;
    }
    visible
}

#[cfg(test)]
mod tests {
    use super::{Line::*, visible_lines};
    #[test]
    fn keeps_first_sighting_and_return_but_not_an_intervening_visit() {
        let rows = [
            Player("I watch from a corner."),
            Narrator("Ada hides the key."),
            Player("I enter the «Lily»."),
            Narrator("Inside «Lily» a man looks up."),
            Other,
            Data,
            Player("How much?"),
            Other,
            Player("Back at the gate, I ask Ada."),
        ];
        assert_eq!(
            visible_lines(&rows, "Ada", true),
            [true, true, false, false, false, true, false, false, true]
        );
        assert!(!visible_lines(&rows, "Ada", false)[8]);
    }
    #[test]
    fn keeps_a_companion_and_group_conversation() {
        let rows = [
            Observer,
            Player("Входим в «Дуб»"),
            Narrator("В «Дубе» Борис садится рядом."),
            Other,
            Player("Как дела?"),
            Other,
        ];
        assert!(visible_lines(&rows, "Борис", false).iter().all(|v| *v));
        let rows = [
            Observer,
            Player("Входим в «Дуб»"),
            Narrator("В «Дуб» входит и Борис."),
            Other,
            Player("Как дела?"),
            Other,
        ];
        assert!(visible_lines(&rows, "Борис", false).iter().all(|v| *v));
        let rows = [
            Observer,
            Player("Сколько стоит?"),
            Narrator("Хозяйка осматривает товар."),
            Other,
        ];
        assert!(visible_lines(&rows, "Борис", false).iter().all(|v| *v));
    }
}
