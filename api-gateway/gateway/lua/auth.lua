local jwt = require("resty.jwt")
local jwks = require("jwks")
local cjson = require("cjson")
local hmac = require("resty.hmac")
local resty_str = require("resty.string")
local http = require("resty.http")

local _M = {}

local function is_elevated_role(role)
    return role == "author" or role == "admin" or role == "super_admin"
end

local function validate_speed_key_for_top_pdps()
    local uri = ngx.var.uri or ""
    if uri ~= "/analytics/metrics/top-pdps" then
        return false
    end

    local auth_header = ngx.req.get_headers()["Authorization"]
    if not auth_header or auth_header == "" then
        return false
    end

    local args = ngx.req.get_uri_args() or {}
    local brand_key = tostring(args["brand_key"] or ""):upper()
    if brand_key == "" then
        return false
    end

    local pipeline_key = os.getenv("X_PIPELINE_KEY") or ""
    if pipeline_key == "" then
        ngx.log(ngx.ERR, "[speed-key] X_PIPELINE_KEY not configured")
        return false
    end

    local httpc = http.new()
    httpc:set_timeout(3000)

    local res, err = httpc:request_uri("http://tenant-router:3004/tenant/pipeline/validate-speed-key", {
        method = "POST",
        headers = {
            ["Content-Type"] = "application/json",
            ["x-pipeline-key"] = pipeline_key,
            ["Authorization"] = auth_header,
        },
        body = cjson.encode({
            brand_key = brand_key,
        }),
    })

    if not res then
        ngx.log(ngx.ERR, "[speed-key] validation request failed: ", err or "unknown")
        return false
    end

    if res.status ~= 200 then
        return false
    end

    local ok, payload = pcall(cjson.decode, res.body or "{}")
    if not ok or not payload or payload.valid ~= true then
        return false
    end

    ngx.req.set_header("x-speed-key-validated", "true")
    ngx.req.set_header("x-brand-id", tostring(payload.brand_key or brand_key):upper())
    return true
end

function _M.authenticate()
    if validate_speed_key_for_top_pdps() then
        return
    end

    -- 0. Check for Push Token Bypass (for notification receiver)
    local push_token = ngx.req.get_headers()["x-push-token"]
    local secret_push_token = os.getenv("PUSH_TOKEN") or "push@notify321"

    if push_token and push_token ~= "" and secret_push_token and secret_push_token ~= "" then
        if push_token == secret_push_token then
             -- Only allow bypass for the receive endpoint
             if ngx.var.uri == "/push/receive" then
                ngx.req.set_header("x-user-id", "notification-service")
                ngx.req.set_header("x-role", "system")
                return
             end
        end
    end

    -- 0.1 Check for Pipeline Key Bypass
    local pipeline_key = ngx.req.get_headers()["x-pipeline-key"]
    local secret_pipeline_key = os.getenv("X_PIPELINE_KEY")
    local auth_header_env = os.getenv("PIPELINE_AUTH_HEADER")

    local is_pipeline_call = false
    if pipeline_key and pipeline_key ~= "" then
        if secret_pipeline_key and secret_pipeline_key ~= "" and pipeline_key == secret_pipeline_key then
            is_pipeline_call = true
        end
        if auth_header_env and auth_header_env ~= "" and pipeline_key == auth_header_env then
            is_pipeline_call = true
        end
    end

    if is_pipeline_call then
        local uri = ngx.var.uri or ""
        local method = ngx.req.get_method()

        local is_onboard_logs_endpoint =
            method == "POST" and (
                uri == "/tenant/onboard/logs" or
                uri == "/tenant/onboard/logs/" or
                uri == "/tenant/tenant-onboard/logs" or
                uri == "/tenant/tenant-onboard/logs/" or
                uri == "/api/tenant/onboard/logs" or
                uri == "/api/tenant/onboard/logs/" or
                uri == "/api/tenant/tenant-onboard/logs" or
                uri == "/api/tenant/tenant-onboard/logs/"
            )

        -- Allow bypass for pipeline-owned tenant routes + onboarding log ingestion endpoints.
        if uri:find("^/tenant/resolve") or 
           uri:find("^/tenant/pipeline/") or 
           uri:find("^/tenant/create") or 
           uri:find("^/tenant/brands") or 
           uri:find("^/analytics/admin/api%-keys") or 
           uri:find("^/analytics/api%-keys") or
           is_onboard_logs_endpoint then
            ngx.req.set_header("x-user-id", "pipeline-service")
            ngx.req.set_header("x-role", "system")
            return
        end
    end


    -- 1. Extract Bearer Token
    local auth_header = ngx.req.get_headers()["Authorization"]
    if not auth_header then
        ngx.status = 401
        ngx.say(cjson.encode({error = "Missing Authorization header"}))
        ngx.exit(401)
    end

    local token = string.match(auth_header, "Bearer%s+(.+)")
    if not token then
        ngx.status = 401
        ngx.say(cjson.encode({error = "Invalid Authorization header format"}))
        ngx.exit(401)
    end

    -- 2. Decode Header to find 'kid' (without verification first)
    local jwt_obj = jwt:load_jwt(token)
    if not jwt_obj or not jwt_obj.header or not jwt_obj.header.kid then
        ngx.status = 401
        ngx.say(cjson.encode({error = "Invalid JWT structure / Missing kid"}))
        ngx.exit(401)
    end

    local kid = jwt_obj.header.kid
    local cache = ngx.shared.jwt_cache
    local cached_payload

    if cache then
        local cached_json = cache:get(token)
        if cached_json then
            local ok, decoded = pcall(cjson.decode, cached_json)
            if ok and decoded then
                cached_payload = decoded
                if decoded.exp and decoded.exp < ngx.time() then
                    cache:delete(token)
                    cached_payload = nil
                end
            end
        end
    end

    local claims
    if cached_payload then
        claims = cached_payload
    else
        -- 3. Fetch Public Key (Expects valid PEM) (Issue 3 Fix)
        local pem_key = jwks.get_public_key(kid)
        if not pem_key then
            ngx.status = 401
            ngx.say(cjson.encode({error = "Unknown or Invalid Key ID"}))
            ngx.exit(401)
        end
        
        -- 4. Verify Signature (RS256)
        -- Verify using the PEM string directly (Issue 1 Verification)
        local verified = jwt:verify(pem_key, token)
        
        if not verified.verified then
             ngx.status = 401
             ngx.say(cjson.encode({error = "Invalid Signature: " .. (verified.reason or "unknown")}))
             ngx.exit(401)
        end

        -- 5. Verify Expiry
        claims = verified.payload
        if claims.exp and claims.exp < ngx.time() then
             ngx.status = 401
             ngx.say(cjson.encode({error = "token_expired"}))
             ngx.exit(401)
        end

        -- cache verified payload briefly
        if cache then
            local ttl = 300
            if claims.exp then
                local remaining = claims.exp - ngx.time()
                if remaining > 0 then
                    ttl = math.min(ttl, remaining)
                else
                    ttl = nil
                end
            end
            if ttl and ttl > 0 then
                cache:set(token, cjson.encode(claims), ttl)
            end
        end
    end

    -- 6. Resolve Brand Context
    local args = ngx.req.get_uri_args() or {}
    local requested_brand = args["brand_key"]
    local is_changelog = ngx.var.uri:lower():match("^/analytics/shopify/changelog/?$")
    if is_changelog and requested_brand ~= nil and (
        type(requested_brand) ~= "string" or #requested_brand > 64 or
        not requested_brand:match("^[A-Za-z0-9][A-Za-z0-9_.%-]*$")
    ) then
        ngx.status = 400
        ngx.say(cjson.encode({error = "Invalid brand"}))
        ngx.exit(400)
    end
    local header_brand = ngx.req.get_headers()["x-brand-id"]
    local target_brand_id = nil

    if requested_brand and requested_brand ~= "" then
        target_brand_id = tostring(requested_brand):upper()
    elseif header_brand and header_brand ~= "" then
        target_brand_id = tostring(header_brand):upper()
    elseif claims.primary_brand_id then
        target_brand_id = tostring(claims.primary_brand_id):upper()
    end

    if not target_brand_id or target_brand_id == "" then
        ngx.status = 403
        ngx.say(cjson.encode({error = "No brand context determined"}))
        ngx.exit(403)
    end

    -- Validate Membership (authors/admins are global; viewers must have brand access)
    local role = claims.role
    local allowed = is_elevated_role(role)
    if not allowed and claims.brand_ids then
        for _, b_id in ipairs(claims.brand_ids) do
            if tostring(b_id):upper() == target_brand_id then
                allowed = true
                break
            end
        end
    end

    if not allowed then
        ngx.status = 403
        ngx.say(cjson.encode({error = "Access denied to this brand"}))
        ngx.exit(403)
    end

    -- 7. Role Check (Coarse)
    if not role then
         ngx.status = 403
         ngx.say(cjson.encode({error = "No role in token"}))
         ngx.exit(403)
    end

    -- Admin Route Protection (author is the elevated role)
    if ngx.var.uri:find("^/admin") then
        if not is_elevated_role(role) then
            ngx.status = 403
            ngx.say(cjson.encode({error = "Admin access required"}))
            ngx.exit(403)
        end
    end

    -- 8. Inject Trusted Headers
    ngx.req.set_header("x-user-id", claims.sub)
    ngx.req.set_header("x-brand-id", target_brand_id)
    ngx.req.set_header("x-role", role)
    if claims.email then
        ngx.req.set_header("x-email", claims.email)
    end
    
    -- 8.1 Inject Permissions for target brand
    local permissions = {}
    local has_active_membership = false
    if is_elevated_role(role) then
        permissions = {"all"}
    elseif claims.memberships then
        for _, m in ipairs(claims.memberships) do
            if tostring(m.brand_id):upper() == target_brand_id then
                permissions = m.permissions or {}
                has_active_membership = true
                break
            end
        end
    end
    ngx.req.set_header("x-permissions", table.concat(permissions, ","))
    if claims.brand_ids then
        local normalized_brand_ids = {}
        for _, b_id in ipairs(claims.brand_ids) do
            table.insert(normalized_brand_ids, tostring(b_id):upper())
        end
        ngx.req.set_header("x-brand-ids", table.concat(normalized_brand_ids, ","))
    end

    -- 9. Gateway-signed header to prevent spoofing downstream
    local gw_secret = os.getenv("GATEWAY_SHARED_SECRET")
    if gw_secret and gw_secret ~= "" then
        local ts = tostring(ngx.time())
        local payload = table.concat({
            tostring(claims.sub or ""),
            tostring(target_brand_id or ""),
            tostring(role or ""),
            ts
        }, "|")
        local hm = hmac:new(gw_secret, hmac.ALGOS.SHA256)
        local sig = hm:final(payload, true) -- hex-encoded
        ngx.req.set_header("x-gw-ts", ts)
        ngx.req.set_header("x-gw-sig", sig)

        -- Changelog verifies this separate principal, including the selected brand's grants.
        if is_changelog then
            local context = ngx.encode_base64(cjson.encode({
                tostring(claims.sub or ""), target_brand_id, role,
                table.concat(permissions, ","), ts, has_active_membership
            }))
            local scoped_hmac = hmac:new(gw_secret, hmac.ALGOS.SHA256)
            ngx.req.set_header("x-changelog-context", context)
            ngx.req.set_header("x-changelog-signature", scoped_hmac:final("shopify-changelog-v1." .. context, true))
        end
    end

    ngx.req.clear_header("Authorization")
end

return _M
