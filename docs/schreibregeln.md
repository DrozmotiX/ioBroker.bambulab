# Schreibregeln für die Bambu Lab-Dokumentation

Diese Regeln gelten für alle Seiten unter `docs/de` und später `docs/en`. Sie gehören nicht zur veröffentlichten Doku, sondern zur Arbeit daran.

## 1. Grundsätze

1. **Der Titel ist die Frage der Nutzer.** Jede Abschnittsüberschrift (`##`) ist eine Frage, so wie Nutzer sie im Forum oder in Issues stellen. Die Fragen stehen schon im Gerüst. Ändere den Wortlaut nur, wenn er missverständlich ist, und schreibe den Grund in die Commit-Nachricht.
2. **Jede Aussage hat eine Quelle.** Belegt wird mit einer Code-Stelle, einem Issue oder einem Forenbeitrag (Format in Abschnitt 4). Eine Aussage ohne Quelle wird nicht geschrieben, sondern als offene Frage notiert.
3. **Nur der aktuelle Stand.** Die Doku beschreibt, wie der Adapter jetzt funktioniert, nicht wie er früher war (Abschnitt 5).
4. **Deutsch ist maßgeblich.** Deutsch wird zuerst geschrieben und abgenommen. Englisch folgt inhaltsgleich, bewusst geschrieben und nicht maschinell übersetzt.
5. **Nur Markdown, das auf GitHub und auf der Doku-Seite (VuePress 2) gleich aussieht** (Abschnitt 6).

## 2. Woher die Inhalte kommen

Die Arbeitsdaten liegen im Ordner `docs-project/` (nicht im Git):

| Datei | Wofür |
|---|---|
| `analysis/doc-outline.md` / `.json` | Gliederung: Seiten, Abschnitte, Priorität, was jeder Abschnitt beantworten muss |
| `analysis/clusters.json` | Zu jedem Bündel die geprüfte Antwort (DE/EN), Belege und die Fragen-IDs |
| `analysis/interview-answers.md` | **Entscheidungen des Entwicklers. Bei Widerspruch gilt diese Datei.** |
| `analysis/code-findings.md` | Bekannte Fehler im Code mit Datei und Zeile |
| `inventory/features.json` | Alle Funktionen mit Code-Stelle und Stolperfallen |
| `corpus/questions.json` | Die Originalfragen mit Link zum Forenbeitrag oder Issue |
| `issues/issue-entwuerfe.md` | Welche Fehler und Funktionen in welcher Version kommen, mit Issue-Nummern |

Jeder Abschnitt im Gerüst trägt zwei unsichtbare Kommentare: `abschnitt:` mit Cluster- und Feature-IDs und `muss beantworten:` mit dem Pflichtinhalt. Beide bleiben stehen. Über die Feature-IDs prüft später ein Skript bei jedem Release, ob sich die belegten Code-Stellen geändert haben.

## 3. Aufbau der Seiten

- **Ordner und Dateien** sind nummeriert, z. B. `01.erste-schritte/01.installation.md`. Jeder Ordner hat eine `README.md` als Inhaltsseite.
- **Eine Seite** hat genau eine Überschrift `#` (Seitentitel). Jeder Abschnitt beginnt mit einer Überschrift `##` (die Nutzerfrage). Unterpunkte nutzen `###`, tiefer geht es nicht.
- **Jeder Abschnitt hat einen festen Anker** direkt vor der Überschrift, z. B. `<a id="add-device-manually"></a>`. Der Anker ist englisch, ändert sich nie und ist in `de` und `en` gleich. Links auf Abschnitte nutzen immer diesen Anker, nie die automatisch erzeugte Überschriften-ID.
- **Reihenfolge im Abschnitt** (siehe [Abschnittsvorlage](vorlage-abschnitt.md)): zuerst die Antwort in ein bis zwei Sätzen, ohne Vorspann wie „Kurz:“, dann die Schritte, zuletzt „Siehe auch“.
- **Abschnitte bleiben eigenständig.** Wer über die Suche auf einem Abschnitt landet, muss ihn ohne die Abschnitte davor verstehen. Wiederholungen ersetzt man durch einen Link.

## 4. Quellen angeben

Die Quelle steht als unsichtbarer Kommentar direkt unter dem Absatz, der Liste oder der Tabelle, die sie belegt:

```markdown
Wird ein Gerät nicht automatisch gefunden, fügst du es im Reiter „Geräte“ über seine Adresse hinzu.
<!-- quelle: code=lib/deviceManagement.js:120@v0.6.0; issue=#203; forum=603844 -->
```

| Art | Schreibweise | Bedeutung |
|---|---|---|
| Code | `code=lib/printer.js:1234@v0.6.0` | Datei und Zeile im Grundstand |
| Issue / PR | `issue=#640`, `pr=#1238` | Issue oder Pull Request in `DrozmotiX/ioBroker.bambulab` |
| Forum | `forum=603844` | Beitrag `https://forum.iobroker.net/post/603844` |
| Entscheidung | `interview=13b` | Antwort im Entwickler-Interview |

Mehrere Quellen werden mit `;` getrennt.

## 5. Versionen

- Grundstand ist **v0.6.2**. Die Doku beschreibt nur diesen Stand. Quellen mit `@v0.6.0` gelten weiter, ihre Zeilennummern beziehen sich auf diese Version.
- Keine Sätze darüber, wie es früher war: kein „bis vX“, kein „seit vX“, keine alten Namen von Schaltflächen. Einzige Ausnahme: der Abschnitt zum Update von 0.4.x/0.5.x, weil die Drucker dabei aus den Instanzeinstellungen zu Geräten umziehen; er beschreibt nur, was beim Update passiert und was du tun musst.
- Mindestversionen, die man zum Betrieb braucht (Node.js, Admin, js-controller), stehen als Voraussetzung da.
- Geplante Funktionen und bekannte Fehler ohne Behebung werden nicht beschrieben. Nötige Umwege stehen als normaler Schritt im Text.

## 6. Erlaubtes Markdown

| Erlaubt | Verboten | Grund |
|---|---|---|
| Überschriften `#`, `##`, `###` | Frontmatter (`---` am Dateianfang) | GitHub zeigt es als Tabelle |
| Absätze, **fett**, *kursiv*, `Code` | `::: tip`, `::: warning` und andere Container | GitHub zeigt sie als Rohtext |
| Nummerierte und einfache Listen | Aufgabenlisten `- [ ]` | VuePress zeigt keine Kästchen |
| Tabellen | Fußnoten `[^1]` | VuePress kennt sie nicht |
| Codeblöcke mit Sprache (` ```json `) | Emoji-Kürzel `:warning:` | unterschiedlich dargestellt |
| GitHub-Hinweise `> [!NOTE]` usw. (siehe unten) | `[[toc]]`, Vue-Komponenten | nur VuePress |
| Relative Links auf `.md`-Dateien | `{{ … }}` außerhalb von Code | VuePress wertet es als Vorlage aus |
| Bilder mit relativem Pfad, `<a id="…"></a>`, `<!-- … -->` | anderes HTML (`<details>`, `<br>`, `<div>`) | uneinheitlich |

**Hinweisblöcke** sind GitHub-Alerts. Sie erscheinen als eingerückter Kasten und unterbrechen den Lesefluss. Deshalb höchstens einer je Abschnitt, und nur, wenn ohne ihn Daten verloren gehen oder die Einrichtung sicher scheitert. Alles andere ist ein normaler Satz. Es gibt genau fünf Arten:

| Art | Wofür |
|---|---|
| `> [!NOTE]` | Ergänzende Information |
| `> [!TIP]` | Abkürzung oder bessere Variante |
| `> [!IMPORTANT]` | Muss man wissen, damit es klappt |
| `> [!WARNING]` | Kann Daten oder Werte verfälschen |
| `> [!CAUTION]` | Kann Daten unwiederbringlich löschen |

GitHub zeigt sie farbig. Die Doku-Seite braucht dafür VuePress 2 mit `@vuepress/plugin-markdown-hint` (`alert: true`); unter VuePress 1 erscheinen sie nur als Zitat.

Weitere Punkte:

- **Links** sind relativ und enden auf `.md`, z. B. `[Gerät hinzufügen](../01.erste-schritte/02.erstes-geraet.md#add-device-manually)`.
- **In Kommentaren** nie zwei Bindestriche hintereinander schreiben, sonst endet der Kommentar zu früh.
- **Bilder** liegen im Ordner des Teils unter `img/` und haben einen Alternativtext. Screenshots entstehen in Phase 5. Bis dahin steht dort `<!-- bild: was das Bild zeigen soll -->`.

## 7. Sprache und Stil

- Die Leser werden mit **du** angesprochen, wie im ioBroker-Forum üblich.
- Kurze Sätze, ein Gedanke pro Satz. Fachbegriffe beim ersten Auftreten kurz erklären.
- **Knapp bleiben.** Ein Abschnitt passt möglichst auf einen Bildschirm. Hintergrund nur, wenn er beim Handeln hilft. Was ein anderer Abschnitt erklärt, wird verlinkt statt wiederholt.
- **Begriffe aus der Oberfläche** stehen genau so da, wie der Admin sie auf Deutsch anzeigt, in Anführungszeichen.
- **State-IDs, Objektnamen und Werte** stehen als `Code`: `bambulab.0.<Gerät>.<State>`.
- Platzhalter in spitzen Klammern: `<Gerät>`, `<Segment>`.
- Zahlen mit Einheit und Leerzeichen. In Code-Beispielen gilt die Schreibweise des Codes.

## 8. Datenschutz

Keine Benutzernamen, Geräte-IDs, IP- oder MAC-Adressen, auch nicht aus Forenbeiträgen. In Beispielen Platzhalter wie `192.168.x.y` oder `<MAC>`. Forenbeiträge werden nur über ihre Nummer zitiert, Inhalte sinngemäß wiedergegeben.

## 9. Ablauf beim Schreiben

1. Ein Schreib-Thread bekommt eine oder mehrere **ganze Seiten**. Nur diese Dateien werden geändert.
2. Inhaltsseiten (`README.md`), Anker und Abschnittstitel ändert nur, wer das Gerüst pflegt.
3. **Ein Commit je Abschnitt**, Nachricht `docs(de): <Seite> – <Frage gekürzt>`.
4. Fertige Abschnitte ersetzen die Zeile *Dieser Abschnitt wird noch geschrieben.*
5. Offene Fragen an den Entwickler stehen im Pull Request, nicht in der Doku.
6. Englisch wird erst geschrieben, wenn der Entwickler die deutsche Fassung abgenommen hat, unter `docs/en` mit denselben Datei- und Ankernamen.

## 10. Verständlich bleiben (Rafał, 07.12.2026)

Kein Kauderwelsch: so wenig Fachwörter wie möglich, Protokoll-Interna (MQTT-Themen, Feldnamen aus dem Bericht des Druckers) nur in der Referenz. Lieber ein Satz weniger als ein Satz, den man zweimal lesen muss. Stil wie bei SourceAnalytix und ESPHome.
