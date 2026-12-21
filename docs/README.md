# Sentinel documentation

New here? Read the [overview](overview.md) first; it needs no technical knowledge. Then follow the path that fits you.

🇹🇷 Türkçe tanıtım: [Sentinel nedir, nasıl çalışır?](tr/README.md)

```mermaid
flowchart LR
    start([Start here]) --> ov[Overview<br/>5 minutes]
    ov --> use{{What do you<br/>want to do?}}
    use -- use it --> ug[User guide] --> mon[Monitoring<br/>and alerts]
    use -- install and run it --> dep[Deployment] --> conf[Configuration] --> ops[Operations]
    use -- understand or<br/>change the code --> req[Requirements] --> arch[Architecture] --> data[Data model<br/>and API] --> con[Contributing]
    use -- judge its security --> sec[Security design] --> dec[Decisions]
```

| Document | Answers | For |
|---|---|---|
| **Product** | | |
| [Overview](overview.md) | What is this, and why does it exist? | everyone |
| [Requirements](requirements.md) | What must it do, for whom, and what is out of scope? | product, developers |
| [Roadmap](roadmap.md) | What is done, and what is missing? | everyone |
| **Using it** | | |
| [User guide](user-guide.md) | How do I use the dashboard? | users |
| [Monitoring and alerts](monitoring.md) | What is checked, and when am I alerted? | users |
| [Security checks](security-checks.md) | How does each security check work? | users |
| [Integrations](integrations.md) | Which outside services can it watch? | users |
| **Running it** | | |
| [Deployment](deployment.md) | How do I install and update it? | operators |
| [Configuration](configuration.md) | Which secrets and settings are there? | operators |
| [Operations](operations.md) | What do I do when something breaks? | operators |
| **Building it** | | |
| [Architecture](architecture.md) | How do the parts fit together? | developers |
| [Data model](data-model.md) | What is stored, and for how long? | developers |
| [REST API](api.md) | Which endpoints are there? | developers |
| [Security design](security.md) | What are the threats and the defences? | developers, reviewers |
| [Decisions](decisions/README.md) | Why was it built this way? | developers |
| [Testing](testing.md) | How is it tested? | developers |
| [Design system](design-system.md) | Colours, type, accessibility, languages | developers, designers |
| [Contributing](../CONTRIBUTING.md) | How do I make a change? | developers |

The diagrams are [Mermaid](https://mermaid.js.org) text inside the Markdown files, so they are reviewed and changed like code. The screenshots show the real dashboard with made-up data.
