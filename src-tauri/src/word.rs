use crate::export::escape_html;
use crate::models::{AppResult, MinutesDocument};
use std::io::{Cursor, Write};
use zip::write::SimpleFileOptions;

const WORD_NS: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const OFFICE_REL_NS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE_REL_NS: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const XML: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#;

const CONTENT_TYPES: &str = r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>
<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>
<Override PartName="/word/footer2.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>
</Types>"#;

fn relationship(id: &str, kind: &str, target: &str) -> String {
    format!(r#"<Relationship Id="{id}" Type="{OFFICE_REL_NS}/{kind}" Target="{target}"/>"#)
}

fn paragraph(style: &str, text: &str) -> String {
    let text: String = text.chars().filter(|ch| matches!(ch, '\t' | '\n' | '\r' | ' '..='\u{d7ff}' | '\u{e000}'..='\u{fffd}' | '\u{10000}'..='\u{10ffff}')).collect();
    let text = escape_html(&text);
    format!(
        r#"<w:p><w:pPr><w:pStyle w:val="{style}"/></w:pPr><w:r><w:t xml:space="preserve">{text}</w:t></w:r></w:p>"#
    )
}

fn append_paragraphs(xml: &mut String, text: &str) {
    for line in text.lines().map(str::trim).filter(|line| !line.is_empty()) {
        xml.push_str(&paragraph("Normal", line));
    }
}

fn sentence(text: &str) -> String {
    let text = text.trim();
    if text.is_empty() || text.ends_with(['。', '！', '？', '；', ';', '.', '!', '?']) {
        text.into()
    } else {
        format!("{text}。")
    }
}

fn heading(xml: &mut String, index: &mut usize, title: &str) {
    const NUMBERS: [&str; 5] = ["一", "二", "三", "四", "五"];
    xml.push_str(&paragraph(
        "Heading1",
        &format!("{}、{title}", NUMBERS[*index]),
    ));
    *index += 1;
}

fn body(doc: &MinutesDocument, title: &str) -> String {
    let mut xml = paragraph("Title", title);
    append_paragraphs(&mut xml, &doc.summary);
    let topics = doc
        .topics
        .iter()
        .filter(|topic| {
            topic
                .discussion
                .as_deref()
                .is_some_and(|text| !text.trim().is_empty())
                || topic.points.iter().any(|text| !text.trim().is_empty())
        })
        .collect::<Vec<_>>();
    let mut section = 0;
    if !topics.is_empty() {
        let title = if doc.template_id == "meeting" {
            "讨论情况"
        } else {
            "主要内容"
        };
        heading(&mut xml, &mut section, title);
        for (index, topic) in topics.into_iter().enumerate() {
            xml.push_str(&paragraph(
                "Heading2",
                &format!("（{}）{}", chinese_number(index + 1), topic.title),
            ));
            if let Some(discussion) = topic
                .discussion
                .as_deref()
                .filter(|text| !text.trim().is_empty())
            {
                append_paragraphs(&mut xml, discussion);
            } else {
                append_paragraphs(
                    &mut xml,
                    &topic
                        .points
                        .iter()
                        .map(|point| sentence(point))
                        .collect::<String>(),
                );
            }
        }
    } else if !doc.highlights.is_empty() {
        heading(&mut xml, &mut section, "主要内容");
        for text in &doc.highlights {
            append_paragraphs(&mut xml, &sentence(text));
        }
    }
    if !doc.decisions.is_empty() {
        heading(
            &mut xml,
            &mut section,
            if doc.template_id == "meeting" {
                "会议结论"
            } else {
                "结论"
            },
        );
        for text in &doc.decisions {
            append_paragraphs(&mut xml, &sentence(text));
        }
    }
    if !doc.action_items.is_empty() {
        heading(&mut xml, &mut section, "后续安排");
        for item in &doc.action_items {
            let details = [
                item.owner
                    .as_deref()
                    .filter(|t| !t.trim().is_empty())
                    .map(|t| format!("负责人为{t}")),
                item.due
                    .as_deref()
                    .filter(|t| !t.trim().is_empty())
                    .map(|t| format!("完成时限为{t}")),
            ]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join("，");
            append_paragraphs(
                &mut xml,
                &format!("{}{}", sentence(&item.task), sentence(&details)),
            );
        }
    }
    if !doc.quotes.is_empty() {
        heading(&mut xml, &mut section, "重要发言");
        for quote in &doc.quotes {
            append_paragraphs(&mut xml, &format!("“{}”", quote.text));
        }
    }
    if !doc.raw_fallback {
        if let Some(note) = doc
            .closing_note
            .as_deref()
            .filter(|note| !note.trim().is_empty())
        {
            heading(&mut xml, &mut section, "待确认事项");
            append_paragraphs(&mut xml, note);
        }
    }
    xml
}

fn chinese_number(index: usize) -> String {
    const DIGITS: [&str; 10] = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
    match index {
        1..=9 => DIGITS[index].into(),
        10 => "十".into(),
        11..=19 => format!("十{}", DIGITS[index % 10]),
        20..=99 if index.is_multiple_of(10) => format!("{}十", DIGITS[index / 10]),
        20..=99 => format!("{}十{}", DIGITS[index / 10], DIGITS[index % 10]),
        _ => index.to_string(),
    }
}

fn styles() -> String {
    format!(
        r#"<w:styles xmlns:w="{WORD_NS}">
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:spacing w:before="0" w:after="0" w:line="570" w:lineRule="exact"/><w:ind w:firstLine="640" w:firstLineChars="200"/><w:jc w:val="both"/></w:pPr><w:rPr><w:rFonts w:ascii="FangSong" w:hAnsi="FangSong" w:eastAsia="仿宋"/><w:sz w:val="32"/><w:lang w:eastAsia="zh-CN"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:keepLines/><w:spacing w:after="420" w:line="680" w:lineRule="atLeast"/><w:ind w:firstLine="0" w:firstLineChars="0"/><w:jc w:val="center"/></w:pPr><w:rPr><w:rFonts w:ascii="FZXiaoBiaoSong-B05" w:hAnsi="FZXiaoBiaoSong-B05" w:eastAsia="方正小标宋简体"/><w:sz w:val="44"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:keepLines/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:rFonts w:ascii="SimHei" w:hAnsi="SimHei" w:eastAsia="黑体"/><w:sz w:val="32"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:keepLines/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:rFonts w:ascii="KaiTi" w:hAnsi="KaiTi" w:eastAsia="楷体"/><w:sz w:val="32"/></w:rPr></w:style>
</w:styles>"#
    )
}

fn footer(align: &str, side: &str) -> String {
    format!(
        r#"<w:ftr xmlns:w="{WORD_NS}"><w:p><w:pPr><w:spacing w:line="240" w:lineRule="auto"/><w:ind w:firstLine="0" w:firstLineChars="0" w:{side}Chars="100"/><w:jc w:val="{align}"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="SimSun" w:hAnsi="SimSun" w:eastAsia="宋体"/><w:sz w:val="28"/></w:rPr><w:t>— </w:t></w:r><w:fldSimple w:instr=" PAGE "><w:r><w:rPr><w:sz w:val="28"/></w:rPr><w:t>1</w:t></w:r></w:fldSimple><w:r><w:rPr><w:sz w:val="28"/></w:rPr><w:t> —</w:t></w:r></w:p></w:ftr>"#
    )
}

pub fn render(doc: &MinutesDocument, title: &str) -> AppResult<Vec<u8>> {
    // A4 with 37 mm top, 28 mm left, and a 156 × 225 mm text area.
    let document = format!(
        r#"<w:document xmlns:w="{WORD_NS}" xmlns:r="{OFFICE_REL_NS}"><w:body>{}<w:sectPr><w:footerReference w:type="default" r:id="rId3"/><w:footerReference w:type="even" r:id="rId4"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="2098" w:right="1474" w:bottom="1984" w:left="1587" w:header="0" w:footer="1190" w:gutter="0"/></w:sectPr></w:body></w:document>"#,
        body(doc, title)
    );
    let root_rels = format!(
        r#"<Relationships xmlns="{PACKAGE_REL_NS}">{}</Relationships>"#,
        relationship("rId1", "officeDocument", "word/document.xml")
    );
    let doc_rels = format!(
        r#"<Relationships xmlns="{PACKAGE_REL_NS}">{}{}{}{}</Relationships>"#,
        relationship("rId1", "styles", "styles.xml"),
        relationship("rId2", "settings", "settings.xml"),
        relationship("rId3", "footer", "footer1.xml"),
        relationship("rId4", "footer", "footer2.xml")
    );
    let settings =
        format!(r#"<w:settings xmlns:w="{WORD_NS}"><w:evenAndOddHeaders/></w:settings>"#);
    let parts = [
        ("[Content_Types].xml", CONTENT_TYPES.to_string()),
        ("_rels/.rels", root_rels),
        ("word/document.xml", document),
        ("word/_rels/document.xml.rels", doc_rels),
        ("word/styles.xml", styles()),
        ("word/settings.xml", settings),
        ("word/footer1.xml", footer("right", "right")),
        ("word/footer2.xml", footer("left", "left")),
    ];
    // Do not write any core, extended, or custom document properties.
    let mut archive = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, part) in parts {
        let options =
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        archive
            .start_file(name, options)
            .map_err(|e| format!("创建 Word 文档失败：{e}"))?;
        write!(archive, "{XML}{part}").map_err(|e| format!("写入 Word 文档失败：{e}"))?;
    }
    archive
        .finish()
        .map(Cursor::into_inner)
        .map_err(|e| format!("生成 Word 文档失败：{e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    #[test]
    fn word_export_preserves_content_and_has_no_document_properties() {
        let data = r#"{"title":"周会","summary":"回顾进度和 A&B。","topics":[{"title":"发布","discussion":"讨论了排期。"}],"decisions":["核对排期"],"action_items":[{"task":"发通知","owner":"王工","due":"周五"}],"closing_note":"确认参加人员"}"#;
        let mut doc = crate::minutes::parse_minutes(data, "meeting", "测试", "周会");
        assert!(!doc.raw_fallback);
        doc.summary.insert("回顾".len(), '\u{1f}');
        let bytes = render(&doc, "周会纪要").unwrap();
        if let Some(path) = std::env::var_os("SONORA_TEST_DOCX") {
            std::fs::write(path, &bytes).unwrap();
        }
        let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        assert!(archive
            .file_names()
            .all(|path| !path.unwrap().starts_with("docProps/")));
        let mut document = String::new();
        archive
            .by_name("word/document.xml")
            .unwrap()
            .read_to_string(&mut document)
            .unwrap();
        for text in [
            "周会纪要",
            "回顾进度和 A&amp;B",
            "讨论了排期",
            "负责人为王工",
            "完成时限为周五",
        ] {
            assert!(document.contains(text), "{text}");
        }
        assert!(!document.contains('\u{1f}'));
        assert!(!document.contains("w:color"));
    }
}
