<#ftl output_format="plainText">
<#include "expiry.ftl">
${msg("emailVerificationBody", link, linkExpiration, realmName, arcExpiry(linkExpiration))}
