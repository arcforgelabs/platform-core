<#ftl output_format="plainText">
<#include "expiry.ftl">
${msg("passwordResetBody", link, linkExpiration, realmName, arcExpiry(linkExpiration))}
