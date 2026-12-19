// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
// SignalDesk 设置页：地址写 alert_actions.conf，API Key 写 storage/passwords（加密存储）。
require(['jquery', 'splunkjs/mvc', 'splunkjs/mvc/simplexml/ready!'], function ($, mvc) {
  var service = mvc.createService({ owner: 'nobody', app: 'signaldesk_alert' })
  var CONF = 'configs/conf-alert_actions/signaldesk'
  var CRED = 'storage/passwords/' + encodeURIComponent('signaldesk:api_key:')

  function say(text, ok) {
    $('#sd-msg').text(text).css('color', ok ? '#1a7f37' : '#cf222e')
  }

  // Splunk SDK 是回调风格，包一层 Promise 好串步骤
  function call(method, path, params) {
    return new Promise(function (resolve, reject) {
      var cb = function (err, res) { err ? reject(err) : resolve(res) }
      if (method === 'GET') service.get(path, params || {}, cb)
      else if (method === 'DELETE') service.del(path, params || {}, cb)
      else service.post(path, params || {}, cb)
    })
  }

  function errText(err) {
    var msgs = err && err.data && err.data.messages
    return (msgs && msgs[0] && msgs[0].text) || (err && err.status) || String(err)
  }

  call('GET', CONF).then(function (res) {
    var c = res.data.entry[0].content
    $('#sd-url').val(c['param.base_url'] || '')
    $('#sd-tls').prop('checked', String(c['param.verify_tls']) !== '0')
  })
  call('GET', CRED).then(
    function () { $('#sd-key').attr('placeholder', 'saved; leave empty to keep it') },
    function () { $('#sd-key').attr('placeholder', 'not set yet') }
  )

  $('#sd-save').on('click', function () {
    var url = $.trim($('#sd-url').val())
    var key = $.trim($('#sd-key').val())
    if (!/^https?:\/\//.test(url)) return say('URL must start with http:// or https://', false)

    say('Saving…', true)
    call('POST', CONF, {
      'param.base_url': url.replace(/\/+$/, ''),
      'param.verify_tls': $('#sd-tls').is(':checked') ? '1' : '0',
    })
      .then(function () {
        if (!key) return
        // 凭据库条目不支持改名覆盖：先删旧的（不存在就忽略），再建
        return call('DELETE', CRED)
          .catch(function () {})
          .then(function () {
            return call('POST', 'storage/passwords', { realm: 'signaldesk', name: 'api_key', password: key })
          })
      })
      .then(function () {
        return call('POST', '/servicesNS/nobody/system/apps/local/signaldesk_alert', { configured: 1 })
      })
      .then(function () {
        $('#sd-key').val('').attr('placeholder', 'saved; leave empty to keep it')
        say('Saved.', true)
      })
      .catch(function (err) { say('Save failed: ' + errText(err), false) })
  })
})
