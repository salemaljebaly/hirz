// A step for a shared library. The credential is an "OpenID Connect id token"
// of the plugin oidc-provider, whose audience is the address of your server.
//
//   hirzRun(url: 'https://hirz.example.com', machine: '<id>', credentialsId: 'hirz',
//           project: 'shop', environment: 'prod', need: ['DB_URL'], script: './deploy.sh')
def call(Map given) {
  ['url', 'machine', 'credentialsId', 'project', 'environment', 'script'].each {
    if (!given[it]) { error("hirzRun needs ${it}.") }
  }
  def settings = [
    "HIRZ_URL=${given.url}", 'HIRZ_SIGN_IN=oidc', "HIRZ_MACHINE=${given.machine}", "HIRZ_PROJECT=${given.project}",
    "HIRZ_ENVIRONMENT=${given.environment}", "HIRZ_PATH=${given.path ?: '/'}", "HIRZ_NEED=${(given.need ?: []).join(',')}",
    "HIRZ_SCRIPT=${given.script}", 'CI=true',
  ]
  withCredentials([string(credentialsId: given.credentialsId, variable: 'HIRZ_ID_TOKEN')]) {
    withEnv(settings) {
      // Nothing of the settings becomes a part of the command itself.
      sh '''
        set -eu
        export PATH="$HOME/.hirz/bin:$PATH"
        command -v hirz > /dev/null || curl -fsSL "$HIRZ_URL/install.sh" | sh
        hirz run -- sh -c "$HIRZ_SCRIPT"
      '''
    }
  }
}
