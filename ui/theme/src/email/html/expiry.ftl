<#-- Link life in hours, never days (24 Nov 2026: "24 hours", not
     "1 day"). Keycloak gives linkExpiration in minutes. -->
<#function arcExpiry m>
  <#if m % 60 == 0>
    <#local h = m / 60>
    <#return h?c + (h == 1)?then(" hour", " hours")>
  </#if>
  <#return m?c + (m == 1)?then(" minute", " minutes")>
</#function>
