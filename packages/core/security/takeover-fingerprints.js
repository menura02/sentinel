/**
 * Subdomain takeover fingerprints: hosted services whose "this resource does
 * not exist" answer means anyone can claim the name. Taken from the services
 * marked "Vulnerable" (with a CNAME pattern) in can-i-take-over-xyz by
 * EdOverflow and contributors, https://github.com/EdOverflow/can-i-take-over-xyz,
 * licensed under CC BY 4.0. Patterns are matched as regular expressions.
 *
 * fingerprint: "NXDOMAIN" means the CNAME target does not resolve; "HTTP_STATUS=n"
 * means the service answers with that status; anything else is matched
 * against the start of the page.
 */

/** @type {{ service: string, cname: string[], fingerprint: string }[]} */
export const SERVICES = [
  { service: 'AWS/Elastic Beanstalk', cname: ['elasticbeanstalk.com'], fingerprint: "NXDOMAIN" },
  { service: 'AWS/S3', cname: ['s3.amazonaws.com'], fingerprint: "The specified bucket does not exist" },
  { service: 'Agile CRM', cname: ['agilecrm.com'], fingerprint: "Sorry, this page is no longer available." },
  { service: 'Airee.ru', cname: ['airee.ru'], fingerprint: "Ошибка 402. Сервис Айри.рф не оплачен" },
  { service: 'Anima', cname: ['animaapp.io'], fingerprint: "The page you were looking for does not exist." },
  { service: 'Bitbucket', cname: ['bitbucket.io'], fingerprint: "Repository not found" },
  { service: 'Discourse', cname: ['trydiscourse.com'], fingerprint: "NXDOMAIN" },
  { service: 'Gemfury', cname: ['furyns.com'], fingerprint: "404: This page could not be found." },
  { service: 'Ghost', cname: ['ghost.io'], fingerprint: "Site unavailable\\.|Failed to resolve DNS path for this host" },
  { service: 'HatenaBlog', cname: ['hatenablog.com'], fingerprint: "404 Blog is not found" },
  { service: 'Help Juice', cname: ['helpjuice.com'], fingerprint: "We could not find what you're looking for." },
  { service: 'Help Scout', cname: ['helpscoutdocs.com'], fingerprint: "No settings were found for this company:" },
  { service: 'Helprace', cname: ['helprace.com'], fingerprint: "HTTP_STATUS=301" },
  { service: 'JetBrains', cname: ['youtrack.cloud'], fingerprint: "is not a registered InCloud YouTrack" },
  { service: 'LaunchRock', cname: ['launchrock.com'], fingerprint: "HTTP_STATUS=500" },
  { service: 'Microsoft Azure', cname: ['azure-api.net', 'azurecontainer.io', 'azurecr.io', 'azuredatalakestore.net', 'azureedge.net', 'azurehdinsight.net', 'azurewebsites.net', 'blob.core.windows.net', 'cloudapp.azure.com', 'cloudapp.net', 'database.windows.net', 'redis.cache.windows.net', 'search.windows.net', 'servicebus.windows.net', 'visualstudio.com'], fingerprint: "NXDOMAIN" },
  { service: 'Ngrok', cname: ['ngrok.io'], fingerprint: "Tunnel .*.ngrok.io not found" },
  { service: 'Readme.io', cname: ['readme.io'], fingerprint: "The creators of this project are still working on making everything perfect!" },
  { service: 'Strikingly', cname: ['s.strikinglydns.com'], fingerprint: "PAGE NOT FOUND." },
  { service: 'Surge.sh', cname: ['na-west1.surge.sh'], fingerprint: "project not found" },
  { service: 'SurveySparrow', cname: ['surveysparrow.com'], fingerprint: "Account not found." },
  { service: 'Uberflip', cname: ['read.uberflip.com'], fingerprint: "The URL you've accessed does not provide a hub." },
  { service: 'Uptimerobot', cname: ['stats.uptimerobot.com'], fingerprint: "page not found" },
  { service: 'Wordpress', cname: ['wordpress.com'], fingerprint: "Do you want to register .*.wordpress.com?" },
  { service: 'Worksites', cname: ['worksites.net'], fingerprint: "Hello! Sorry, but the website you&rsquo;re looking for doesn&rsquo;t exist." },
];
